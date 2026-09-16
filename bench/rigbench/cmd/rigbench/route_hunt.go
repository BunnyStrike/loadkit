// This file backs the G4 scene-hunt continuation of `rigbench route nav`
// (slice 3): a real live-MangoHud Sample for internal/scenehunt.Deps, a
// config-fact reader over the slice-1 capabilities artifact
// (internal/capmap), and the scene-candidate report the CLI writes after
// internal/scenehunt.Hunt returns.
package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/capbound"
	"github.com/bunnystrike/rigbench/internal/capmap"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/scenehunt"
)

// sampleMangoHud satisfies scenehunt.Deps.Sample against a real, live
// MangoHud log directory: it finds the newest CSV written since windowMs ago
// (newestMangoHudLog, fixedroute_cmd.go — the same "MangoHud armed?" freshness
// check fixed_route uses), parses it with the MangoHud adapter
// (capture.NewMangoHud, internal/capture/mangohud.go), computes metrics
// (internal/metrics.Compute), and derives gpu_load mean/max from the trace's
// "gpu_load" Extra series (the exact column name mangohud.go keeps —
// internal/capture/mangohud.go's mangoHudTelemetryColumns).
func sampleMangoHud(logDir string, windowMs int, now func() time.Time) (capbound.Sample, error) {
	since := now().Add(-time.Duration(windowMs) * time.Millisecond)
	raw, err := newestMangoHudLog(logDir, since)
	if err != nil {
		return capbound.Sample{}, fmt.Errorf("sampleMangoHud: %w", err)
	}
	f, err := os.Open(raw)
	if err != nil {
		return capbound.Sample{}, fmt.Errorf("sampleMangoHud: opening %s: %w", raw, err)
	}
	defer f.Close()

	tr, err := capture.NewMangoHud().Parse(f)
	if err != nil {
		return capbound.Sample{}, fmt.Errorf("sampleMangoHud: parsing %s: %w", raw, err)
	}
	m := metrics.Compute(tr)
	if m.FrameCount == 0 {
		return capbound.Sample{}, fmt.Errorf("sampleMangoHud: %s has no valid frames in the sample window", raw)
	}

	gpuMean, gpuMax := gpuLoadMeanMax(tr.Extra["gpu_load"])

	return capbound.Sample{
		FPSAvg:      m.FPSAvg,
		FPS1PctLow:  m.FPS1PercentLow,
		GPULoadMean: gpuMean,
		GPULoadMax:  gpuMax,
		FrameCapHz:  m.FrameCapHz,
		Frames:      m.FrameCount,
	}, nil
}

// gpuLoadMeanMax computes the mean and max of a gpu_load Extra series,
// skipping NaN cells (an unparseable cell in the source CSV — mangohud.go
// records those as NaN rather than dropping the row). A series with no
// parseable value yields 0/0.
func gpuLoadMeanMax(series []float64) (mean, max float64) {
	var sum float64
	var n int
	for _, v := range series {
		if math.IsNaN(v) {
			continue
		}
		sum += v
		if v > max {
			max = v
		}
		n++
	}
	if n == 0 {
		return 0, 0
	}
	return sum / float64(n), max
}

// criticalCapNames are the capmap Setting names (lowercased substring match)
// that carry a numeric frame-cap/frame-limit fact, reusing capmap's own
// honesty-critical vocabulary (internal/capmap/capmap.go's criticalKeywords)
// rather than inventing a second one.
var criticalCapNames = []string{"frame rate limit", "frame limit", "frame cap", "fps limit"}

// criticalVSyncNames are the capmap Setting names (lowercased substring
// match) that carry the VSync fact.
var criticalVSyncNames = []string{"vsync", "v-sync"}

// capConfigFromArtifact builds a capbound.Config for scene classification,
// starting from capbound.DefaultConfig(refreshHz) and layering in VSync/
// frame-cap facts read from the slice-1 capabilities artifact
// (internal/capmap.Load) when one is given and loads cleanly. It NEVER fails
// the run: a missing or unparseable artifact — or an empty path — just means
// fewer config signals, so scenehunt.Hunt still gets a usable Config for its
// cap-bound classification (internal/capbound.Classify's configCap check).
func capConfigFromArtifact(path string, refreshHz int) capbound.Config {
	cfg := capbound.DefaultConfig(refreshHz)
	if path == "" {
		return cfg
	}
	g, err := capmap.Load(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "rigbench route nav: --capabilities %s: %v (using default config facts)\n", path, err)
		return cfg
	}
	for _, s := range g.Settings {
		name := strings.ToLower(s.Name)
		cur := strings.ToLower(strings.TrimSpace(s.Current))
		if matchesAny(name, criticalVSyncNames) && truthy(cur) {
			cfg.ConfigVSync = true
		}
		if matchesAny(name, criticalCapNames) {
			if hz, ok := parseHz(cur); ok {
				cfg.ConfigCapHz = hz
			}
		}
	}
	return cfg
}

func matchesAny(name string, keywords []string) bool {
	for _, k := range keywords {
		if strings.Contains(name, k) {
			return true
		}
	}
	return false
}

func truthy(cur string) bool {
	switch cur {
	case "on", "true", "enabled", "yes", "1":
		return true
	default:
		return false
	}
}

// minPlausibleHz and maxPlausibleHz bound the refresh-rate range parseHz will
// accept, so a stray large number in a Current string (e.g. a resolution or a
// misparsed setting) can't become a bogus capbound.Config.ConfigCapHz.
const (
	minPlausibleHz = 20
	maxPlausibleHz = 1000
)

// parseHz extracts a positive integer Hz value from a Current string such as
// "60", "60hz", or "60 fps" — the shapes the settings mapper's Current field
// takes for a numeric frame-cap setting (internal/capmap). Values outside a
// plausible refresh-rate range are rejected (not found) rather than trusted.
func parseHz(cur string) (int, bool) {
	digits := strings.Builder{}
	for _, r := range cur {
		if r >= '0' && r <= '9' {
			digits.WriteRune(r)
		} else if digits.Len() > 0 {
			break // stop at the first non-digit run after digits (e.g. "60hz")
		}
	}
	if digits.Len() == 0 {
		return 0, false
	}
	n, err := strconv.Atoi(digits.String())
	if err != nil || n < minPlausibleHz || n > maxPlausibleHz {
		return 0, false
	}
	return n, true
}

// sceneReport is the on-disk record of a G4 scene-hunt run: the candidate
// scenehunt.Hunt returned (nil if none), whether it was accepted (a
// GPU-bound verdict), and the terminal navloop.Outcome.
type sceneReport struct {
	Game      string                    `json:"game"`
	Accepted  bool                      `json:"accepted"`
	Candidate *scenehunt.SceneCandidate `json:"candidate,omitempty"`
	Outcome   navloop.Outcome           `json:"outcome"`
}

// Save writes the report as indented JSON, creating parent directories —
// mirrors navloop.Transcript.Save's shape (internal/navloop/session.go).
func (r sceneReport) Save(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}
