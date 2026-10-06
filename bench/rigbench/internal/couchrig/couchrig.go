// Package couchrig adapts rigbench's native profile/manifest data to the
// couchrig.com ingest contract (POST /api/rigbench/ingest) and posts it.
//
// This is the ONLY place that knows couchrig's wire shape and its enum
// vocabulary. rigbench's own data uses different vocabularies - a resolution
// is "2560x1440", an upscaler is "fsr2" - and couchrig's Benchmarks collection
// validates against a fixed enum ("1440p", "fsr-quality", ...). A value that
// does not map is NEVER guessed into a neighbouring enum: a mis-labelled
// benchmark is worse than a missing one (it corrupts every comparison built on
// it), which is the exact failure the whole provenance system exists to
// prevent. Unmappable values are reported to the caller, not invented.
package couchrig

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Payload is the couchrig ingest body. Mirrors what
// apps/couchrig/lib/rigbench/bundle.ts parseIngestBundle requires: a profile
// object with aggregates, a platform object, and a non-empty manifests array.
type Payload struct {
	Profile   Profile    `json:"profile"`
	Platform  Platform   `json:"platform"`
	Manifests []Manifest `json:"manifests"`
}

// Profile carries the per-workload aggregates and, optionally, a device-level
// rig_index. RigIndex is a pointer so "no baseline, no index" is transmitted as
// absent (couchrig then leaves Device.rigIndex untouched) rather than as a
// fabricated 0 - a rig_index without a baseline is meaningless (spec §B3).
type Profile struct {
	Aggregates map[string]Aggregate `json:"aggregates"`
	RigIndex   *float64             `json:"rig_index,omitempty"`
}

// Aggregate is one workload's scored result in couchrig's shape.
type Aggregate struct {
	FPSAvg       float64  `json:"fps_avg"`
	FPS1PctLow   *float64 `json:"fps_1pct_low,omitempty"`
	BundleHashes []string `json:"bundle_hashes,omitempty"`
	Valid        bool     `json:"valid"`
	// Zones carries per-zone cross-pass aggregates for a zoned workload
	// (superbench spec §7.3). Absent for other workloads.
	Zones []Zone `json:"zones,omitempty"`
}

// Zone is one superbench zone's cross-pass figures (superbench spec §7.3),
// pushed so couchrig can store per-zone results. Absent for other workloads.
type Zone struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Frames         int      `json:"frames"`
	AvgFPS         float64  `json:"avg_fps"`
	Low1PctFPS     float64  `json:"low_1pct_fps"`
	P99FrametimeMs float64  `json:"p99_frametime_ms"`
	GPUShare       *float64 `json:"gpu_share"`
}

// Platform is the run environment. Every field is optional in couchrig's parser;
// os/session drive the benchmark row's OS + provenance. Version fields rigbench
// does not yet capture (proton/mesa/steamos versions) are left empty rather than
// invented - an empty provenance field lands the row PENDING, which is honest;
// a fabricated version would land it APPROVED on a lie.
type Platform struct {
	OS             string `json:"os,omitempty"`
	SteamOSVersion string `json:"steamos_version,omitempty"`
	// ProtonVersion is the pinned Proton build, or NativeProton for a run with no
	// Proton in the loop. Empty means "not recorded" - never use it to mean native.
	ProtonVersion string `json:"proton_version,omitempty"`
	MesaVersion   string `json:"mesa_version,omitempty"`
	// SteamOSBuildID is os-release's BUILD_ID - one SteamOS release ships many
	// builds, so the release alone does not identify the image.
	SteamOSBuildID string `json:"steamos_build_id,omitempty"`
	// SteamOSBranch is the update track (rel | beta | preview | rc | bc). A
	// beta-track image carries a different Mesa and different kernel patches
	// than stable, so numbers from two tracks are not directly comparable.
	// Empty means "not recorded" and must never be defaulted to a guess.
	SteamOSBranch   string `json:"steamos_branch,omitempty"`
	GamescopeVer    string `json:"gamescope_version,omitempty"`
	MangoHudVersion string `json:"mangohud_version,omitempty"`
	Session         string `json:"session,omitempty"`
}

// Manifest is one workload's run metadata. run_id, workload and bundle_hash are
// required by couchrig's parser; settings.resolution/preset/upscaling gate
// whether the row is written (couchrig skips a manifest whose resolution is not
// one of its tiers or whose preset is empty).
type Manifest struct {
	RunID        string `json:"run_id"`
	Workload     string `json:"workload"`
	BundleHash   string `json:"bundle_hash"`
	SteamBuildID string `json:"steam_build_id,omitempty"`
	CaptureTool  string `json:"capture_tool,omitempty"`
	// CaptureSource is the provenance tier: "benchmark" (the game's own benchmark
	// writer), "runner" (rigbench drove a scripted benchmark), or "imported" (a
	// hand/fixed-route MangoHud capture — weaker evidence). couchrig uses it to
	// label the scene honestly and to distinguish imported numbers from a game's
	// own benchmark, instead of assuming every rigbench row is a built-in benchmark.
	CaptureSource string `json:"capture_source,omitempty"`
	// Scene names the actual run — the route/save scenario (e.g. "spider-man-fixed").
	// couchrig prefers this over inventing a scene string; for imported captures it
	// is the fixed-route, not a built-in benchmark.
	Scene    string   `json:"scene,omitempty"`
	Settings Settings `json:"settings"`
}

// Settings is the couchrig-normalized settings triple. Values are already
// mapped to couchrig's vocabulary by the Normalize* functions; an empty value
// means "could not map" and couchrig will skip the row (reported by the caller).
type Settings struct {
	Resolution string `json:"resolution"`
	Preset     string `json:"preset"`
	Upscaling  string `json:"upscaling"`
}

// NativeProton is the protonVersion value for a run with NO Proton in the loop -
// a native Linux build (Feral's Shadow of the Tomb Raider port, Valve's own
// titles). It exists because "which Proton?" HAS a real answer for such a run -
// "none, it ran natively" - and an empty field cannot say that: empty means "we
// did not record it". couchrig's publish gate requires protonVersion, so a
// native title with an empty field can never be approved however well it was
// measured. That is exactly what stranded the first SOTTR row.
//
// This is not a way to make the gate pass. It is a claim about the run, and it
// is checkable: a Proton run has a Wine prefix under steamapps/compatdata/<appid>
// and keeps its saves inside it, while a native build writes to XDG paths
// (SOTTR: ~/.local/share/feral-interactive/...). State it only when that holds.
const NativeProton = "native"

// IsNativeProton reports whether a protonVersion states an explicitly native run.
func IsNativeProton(s string) bool {
	return strings.EqualFold(strings.TrimSpace(s), NativeProton)
}

// placeholderProton are values that LOOK filled in but state nothing. They are
// worse than empty: empty is honestly "not recorded" and lands the row pending,
// whereas these satisfy a non-empty check and would approve a row whose runtime
// no reader can actually check. "latest" is in here for the same reason the
// couchrig field says never to use it - it names whatever shipped that week, so
// it does not identify the run even in principle.
var placeholderProton = map[string]bool{
	"none": true, "n/a": true, "na": true, "null": true, "nil": true,
	"unknown": true, "tbd": true, "-": true, "--": true, "?": true, "latest": true,
}

// NormalizeProton canonicalises an operator-supplied --proton value.
//
//   - ""            -> ("", true):           not recorded; honest, lands the row pending.
//   - "native"      -> (NativeProton, true): explicitly no Proton, any casing.
//   - a version     -> (trimmed, true):      passed through verbatim; rigbench does
//     not know couchrig's version vocabulary and must not invent one.
//   - a placeholder -> ("", false):          refused, so the caller can fail loudly
//     instead of shipping a value that says nothing.
func NormalizeProton(s string) (string, bool) {
	v := strings.TrimSpace(s)
	switch {
	case v == "":
		return "", true
	case IsNativeProton(v):
		return NativeProton, true
	case placeholderProton[strings.ToLower(v)]:
		return "", false
	}
	return v, true
}

// couchResolutions is couchrig's fixed set (Benchmarks collection `resolution`).
var couchResolutions = map[string]bool{"1080p": true, "1440p": true, "4k": true}

// NormalizeResolution maps rigbench's "WIDTHxHEIGHT" (or an already-tiered value)
// to couchrig's resolution tier, keyed on HEIGHT so ultrawides collapse to the
// tier a reader compares by. Returns ("", false) for anything it cannot place -
// the caller then skips that row rather than mislabel its resolution.
func NormalizeResolution(s string) (string, bool) {
	s = strings.TrimSpace(strings.ToLower(s))
	if couchResolutions[s] {
		return s, true
	}
	// "2560x1440" -> height 1440
	if i := strings.IndexAny(s, "x×"); i >= 0 {
		h := strings.TrimSpace(s[i+1:])
		switch h {
		case "1080":
			return "1080p", true
		case "1440":
			return "1440p", true
		case "2160":
			return "4k", true
		}
	}
	return "", false
}

// NormalizeOS maps rigbench's platform.Info.OS to couchrig's os enum
// (steamos|bazzite|bazzite-nvidia|windows). Returns ("", false) for an OS
// couchrig has no value for - the row still uploads (os is optional in the
// parser) but with no os attributed, rather than a wrong one.
func NormalizeOS(os string) (string, bool) {
	l := strings.ToLower(strings.TrimSpace(os))
	switch {
	case l == "":
		return "", false
	case strings.Contains(l, "bazzite") && strings.Contains(l, "nvidia"):
		return "bazzite-nvidia", true
	case strings.Contains(l, "bazzite"):
		return "bazzite", true
	case strings.Contains(l, "steamos"):
		return "steamos", true
	case strings.Contains(l, "windows"):
		return "windows", true
	}
	return "", false
}

// NormalizeUpscaling maps a run's rigbench settings (an "upscaler" key like
// "fsr2"/"none" plus an "upscaler_quality") to couchrig's upscaling enum
// (none|fsr-quality|fsr-balanced|fsr-performance).
//
// The three return values are (value, confident, present):
//   - present=false: no upscaler in the settings at all -> caller should treat
//     as "none" only if it is sure the run was native; otherwise leave it.
//   - confident=true: an unambiguous mapping (native off, or an FSR run whose
//     quality index names a couchrig tier).
//   - confident=false: an FSR run whose quality index does NOT name a couchrig
//     tier (e.g. Cyberpunk's "0" = Auto/dynamic, which couchrig has no value
//     for). The caller MUST NOT silently ship this - it requires an explicit
//     operator --upscaling to say what tier it actually was, or the row is
//     skipped. couchrig has no DLSS/XeSS tiers, so those are also unconfident.
//
// fsrQualityTier is deliberately conservative and small: only the exact FSR2
// quality strings whose meaning is stable across the games rigbench benches.
func NormalizeUpscaling(settings map[string]string) (value string, confident, present bool) {
	up := strings.ToLower(strings.TrimSpace(settings["upscaler"]))
	if up == "" {
		up = strings.ToLower(strings.TrimSpace(settings["upscaling"]))
	}
	if up == "" {
		return "", false, false
	}
	if up == "none" || up == "off" || up == "native" {
		return "none", true, true
	}
	if couchUpscalings[up] { // already a couchrig value (recipe authored it directly)
		return up, true, true
	}
	if strings.HasPrefix(up, "fsr") {
		q := strings.ToLower(strings.TrimSpace(settings["upscaler_quality"]))
		if tier, ok := fsrQualityTier[q]; ok {
			return tier, true, true
		}
		return "", false, true // FSR on, tier unknown - needs explicit --upscaling
	}
	return "", false, true // dlss/xess/unknown - couchrig has no tier for it
}

var couchUpscalings = map[string]bool{"none": true, "fsr-quality": true, "fsr-balanced": true, "fsr-performance": true}

// fsrQualityTier maps the *named* FSR quality strings couchrig can represent.
// Numeric indices ("0","1",...) are intentionally absent: their meaning is
// per-game (Cyberpunk "0" is Auto, not a tier), so a number is unconfident and
// the caller must be told, not have a tier guessed for it.
var fsrQualityTier = map[string]string{
	"quality":     "fsr-quality",
	"balanced":    "fsr-balanced",
	"performance": "fsr-performance",
}

// Post uploads a payload to couchrig's ingest endpoint with a runner bearer
// token. Returns the decoded response (written/skipped) on 2xx, or an error
// carrying the status + body on anything else - a non-2xx is never swallowed.
//
// signKey, when a valid ed25519 private key, signs the exact marshaled body
// and carries the signature in X-Rigbench-Signature (base64-std) so couchrig
// can verify the upload came from a runner holding the matching key. A nil or
// short key sends no header - the upload stays unsigned rather than sending a
// header that would fail verification.
func Post(client *http.Client, url, token string, p Payload, signKey ed25519.PrivateKey) (*Response, error) {
	body, err := json.Marshal(p)
	if err != nil {
		return nil, fmt.Errorf("couchrig: marshal payload: %w", err)
	}
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("couchrig: build request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	if len(signKey) == ed25519.PrivateKeySize { // sign the exact body when a key is configured
		sig := ed25519.Sign(signKey, body)
		req.Header.Set("X-Rigbench-Signature", base64.StdEncoding.EncodeToString(sig))
	}
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("couchrig: POST %s: %w", url, err)
	}
	defer resp.Body.Close()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("couchrig: ingest returned %d: %s", resp.StatusCode, strings.TrimSpace(string(rb)))
	}
	var out Response
	if err := json.Unmarshal(rb, &out); err != nil {
		return nil, fmt.Errorf("couchrig: decode response (%d): %w", resp.StatusCode, err)
	}
	out.Status = resp.StatusCode
	return &out, nil
}

// Response is couchrig's ingest reply.
type Response struct {
	OK         bool         `json:"ok"`
	Written    int          `json:"written"`
	Skipped    []SkipReason `json:"skipped"`
	Idempotent bool         `json:"idempotent"`
	BundleURL  string       `json:"bundleUrl"`
	Status     int          `json:"-"`
}

// SkipReason is one workload couchrig declined to write (unmapped game, bad
// settings). Surfaced to the operator verbatim - never hidden.
type SkipReason struct {
	Workload string `json:"workload"`
	Reason   string `json:"reason"`
}
