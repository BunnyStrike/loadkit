package capture

import (
	"bufio"
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
)

// superbench is rig's own benchmark (superbench/, spec
// docs/superpowers/specs/2026-09-22-superbench-design.md). Its result file is
// self-timed and self-describing: line 1 is "# superbench-meta: {json}", then a
// per-frame CSV. Unlike third-party benchmark writers we control this format,
// so the adapter is STRICT: a malformed row or an inconsistent field is an
// import error, never a skipped row.

const (
	SuperbenchSchemaVersion = 1
	SuperbenchTransition    = "transition"
	superbenchMetaPrefix    = "# superbench-meta: "
	// superbenchReconcileTolerance is the max relative disagreement between the
	// harness's own zone_summary avg_fps and the avg recomputed from the rows.
	superbenchReconcileTolerance = 0.005
	// superbenchFrametimeTolerance (ms): each row's frametime_ms must equal its
	// t_ms delta. Rows carry 4 decimals, so honest rounding stays under
	// 0.0002 ms; an edited frametime cannot hide inside 0.001.
	superbenchFrametimeTolerance = 0.001
	// superbenchMeasuredMsTolerance (ms): meta measured_ms must equal the last
	// row's t_ms (check_result.py MEASURED_MS_TOL).
	superbenchMeasuredMsTolerance = 0.001
	// superbenchExpectedRenderer is the only renderer the harness runs on
	// (it exits 7 otherwise). Readers stay renderer-agnostic (CONTRACT.md
	// "Conformance"), so another value is recorded and warned about, never
	// rejected.
	superbenchExpectedRenderer = "forward_plus/vulkan"
)

// superbenchPresets is CONTRACT.md's preset set (check_result.py PRESETS).
var superbenchPresets = map[string]bool{"low": true, "medium": true, "high": true, "ultra": true}

var superbenchHeader = []string{"frame", "t_ms", "frametime_ms", "gpu_ms", "zone"}

// superbenchMetaKeys is the CONTRACT.md "Meta" field list, verbatim and in
// order (global-constraints.md: "all 16 required, no others"). Presence is
// checked structurally (§ validateSuperbenchMetaShape) BEFORE the typed
// decode, because a typed decode alone lets a missing or null field pass
// silently as its zero value - e.g. an absent max_fps reads as 0 (a value
// that also happens to be the one honesty requires), and an absent
// resolution_requested/resolution_applied pair both read as "" and compare
// equal. That is a fail-OPEN bug for a format whose entire job is catching a
// dishonest run, so shape is verified independently of Go's zero values.
var superbenchMetaKeys = []string{
	"schema_version", "build_id", "engine_version", "renderer", "preset",
	"resolution_requested", "resolution_applied", "vsync", "max_fps", "fullscreen",
	"adapter", "zones", "warmup_ms", "measured_ms", "frame_count", "zone_summary",
}
var superbenchAdapterKeys = []string{"name", "vendor", "api_version"}
var superbenchZoneKeys = []string{"id", "name", "t_start_ms", "t_end_ms"}
var superbenchZoneSummaryKeys = []string{"id", "frames", "avg_fps"}

type SuperbenchZone struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	TStartMs float64 `json:"t_start_ms"`
	TEndMs   float64 `json:"t_end_ms"`
}

type SuperbenchZoneSummary struct {
	ID     string  `json:"id"`
	Frames int     `json:"frames"`
	AvgFPS float64 `json:"avg_fps"`
}

type SuperbenchAdapterInfo struct {
	Name       string `json:"name"`
	Vendor     string `json:"vendor"`
	APIVersion string `json:"api_version"`
}

// SuperbenchMeta is the result file's meta line (CONTRACT.md "Meta").
type SuperbenchMeta struct {
	SchemaVersion       int                     `json:"schema_version"`
	BuildID             string                  `json:"build_id"`
	EngineVersion       string                  `json:"engine_version"`
	Renderer            string                  `json:"renderer"`
	Preset              string                  `json:"preset"`
	ResolutionRequested string                  `json:"resolution_requested"`
	ResolutionApplied   string                  `json:"resolution_applied"`
	VSync               string                  `json:"vsync"`
	MaxFPS              int                     `json:"max_fps"`
	Fullscreen          string                  `json:"fullscreen"`
	Adapter             SuperbenchAdapterInfo   `json:"adapter"`
	Zones               []SuperbenchZone        `json:"zones"`
	WarmupMs            float64                 `json:"warmup_ms"`
	MeasuredMs          float64                 `json:"measured_ms"`
	FrameCount          int                     `json:"frame_count"`
	ZoneSummary         []SuperbenchZoneSummary `json:"zone_summary"`
}

// SuperbenchRun is a parsed result: the canonical Trace plus the per-frame
// series a Trace cannot carry. gpu_ms deliberately does NOT go in Trace.Extra:
// record.TelemetryFromTrace treats any Extra as MangoHud sensor telemetry.
type SuperbenchRun struct {
	Meta     SuperbenchMeta
	MetaLine string // line 1 verbatim - the harness's own readback, hashed as settings_hash
	Trace    Trace
	Zone     []string  // per frame, parallel to Trace.Frames
	GPUMs    []float64 // per frame; nil when any row lacks gpu_ms
	// Warnings are non-fatal findings the caller prints (e.g. a renderer
	// other than forward_plus/vulkan: recorded, not rejected - CONTRACT.md).
	Warnings []string
}

// HeadlineTrace is the trace the headline figures are computed from: zone frames
// only. Transition frames carry each zone switch's one-off cost (S4 operator
// decision, 2026-09-23), so they are left out of the headline exactly as they are
// left out of every zone's statistics. TimeMs is re-accumulated from the kept
// frametimes, so the elapsed span, and therefore fps_avg, covers exactly the
// kept frames with no gap where a transition was. The raw result file, sealed in
// the bundle, still holds every frame.
func (r SuperbenchRun) HeadlineTrace() Trace {
	out := r.Trace
	out.Frames = nil
	out.CorruptFrames = 0
	elapsed := 0.0
	for i, f := range r.Trace.Frames {
		if r.Zone[i] == SuperbenchTransition {
			continue
		}
		elapsed += f.FrametimeMs
		out.Frames = append(out.Frames, Frame{TimeMs: elapsed, FrametimeMs: f.FrametimeMs, Corrupt: f.Corrupt})
		if f.Corrupt {
			out.CorruptFrames++
		}
	}
	return out
}

type superbench struct{}

// NewSuperbench returns the adapter for superbench result files.
func NewSuperbench() Adapter { return superbench{} }

func (superbench) Name() string { return "superbench" }

func (superbench) Parse(r io.Reader) (Trace, error) {
	run, err := ParseSuperbench(r)
	return run.Trace, err
}

// ParseSuperbench parses, validates and reconciles one result file.
func ParseSuperbench(r io.Reader) (SuperbenchRun, error) {
	var run SuperbenchRun
	br := bufio.NewReader(r)
	first, err := br.ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return run, err
	}
	first = strings.TrimRight(first, "\r\n")
	if !strings.HasPrefix(first, superbenchMetaPrefix) {
		return run, fmt.Errorf("%w: line 1 is not a superbench meta line", ErrUnknownHeader)
	}
	run.MetaLine = first
	metaJSON := strings.TrimPrefix(first, superbenchMetaPrefix)
	if err := validateSuperbenchMetaShape([]byte(metaJSON)); err != nil {
		return run, err
	}
	dec := json.NewDecoder(strings.NewReader(metaJSON))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&run.Meta); err != nil {
		return run, fmt.Errorf("superbench: meta line: %w", err)
	}
	if err := validateSuperbenchMeta(run.Meta); err != nil {
		return run, err
	}
	if run.Meta.Renderer != superbenchExpectedRenderer {
		run.Warnings = append(run.Warnings, fmt.Sprintf(
			"superbench: renderer %q is not %s; recorded, not rejected (the harness itself refuses other renderers with exit 7)",
			run.Meta.Renderer, superbenchExpectedRenderer))
	}

	cr := csv.NewReader(br)
	cr.FieldsPerRecord = len(superbenchHeader)
	header, err := cr.Read()
	if err != nil {
		return run, fmt.Errorf("%w: %v", ErrUnknownHeader, err)
	}
	// Exact column names and order, no whitespace tolerance: the same rule
	// as check_result.py (rows[0] == HEADER), so the two readers agree.
	if strings.Join(header, ",") != strings.Join(superbenchHeader, ",") {
		return run, fmt.Errorf("%w: header %q, want exactly %q", ErrUnknownHeader, header, superbenchHeader)
	}
	col := map[string]int{}
	for i, name := range superbenchHeader {
		col[name] = i
	}
	known := map[string]bool{SuperbenchTransition: true}
	for _, z := range run.Meta.Zones {
		known[z.ID] = true
	}

	run.Trace = Trace{Source: "superbench/" + run.Meta.BuildID, ToolVersion: run.Meta.EngineVersion, Extra: map[string][]float64{}}
	var gpu []float64
	gpuComplete := true
	prevT := 0.0
	for {
		rec, err := cr.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return run, fmt.Errorf("superbench: %w", err)
		}
		i := len(run.Trace.Frames)
		if frame, err := strconv.Atoi(strings.TrimSpace(rec[col["frame"]])); err != nil || frame != i {
			return run, fmt.Errorf("superbench: row %d: frame %q, want %d", i, rec[col["frame"]], i)
		}
		t, err1 := superbenchFloat(rec[col["t_ms"]])
		ft, err2 := superbenchFloat(rec[col["frametime_ms"]])
		if err1 != nil || err2 != nil {
			return run, fmt.Errorf("superbench: row %d: non-numeric t_ms/frametime_ms", i)
		}
		if ft <= 0 || t < prevT {
			return run, fmt.Errorf("superbench: row %d: frametime_ms %v <= 0 or t_ms %v went backwards", i, ft, t)
		}
		if math.Abs(ft-(t-prevT)) > superbenchFrametimeTolerance {
			return run, fmt.Errorf("superbench: row %d: frametime_ms %.4f disagrees with the t_ms delta %.4f", i, ft, t-prevT)
		}
		zone := strings.TrimSpace(rec[col["zone"]])
		if !known[zone] {
			return run, fmt.Errorf("superbench: row %d: zone %q is not declared in the meta", i, zone)
		}
		if g := strings.TrimSpace(rec[col["gpu_ms"]]); g == "" {
			gpuComplete = false
		} else if v, err := superbenchFloat(g); err != nil || v < 0 {
			return run, fmt.Errorf("superbench: row %d: gpu_ms %q", i, g)
		} else {
			gpu = append(gpu, v)
		}
		run.Trace.Frames = append(run.Trace.Frames, Frame{TimeMs: t, FrametimeMs: ft})
		run.Zone = append(run.Zone, zone)
		prevT = t
	}
	if len(run.Trace.Frames) == 0 {
		return run, fmt.Errorf("superbench: no frame rows")
	}
	if len(run.Trace.Frames) != run.Meta.FrameCount {
		return run, fmt.Errorf("superbench: %d rows but meta frame_count %d", len(run.Trace.Frames), run.Meta.FrameCount)
	}
	if math.Abs(run.Meta.MeasuredMs-prevT) > superbenchMeasuredMsTolerance {
		return run, fmt.Errorf("superbench: measured_ms %.4f != the last row's t_ms %.4f", run.Meta.MeasuredMs, prevT)
	}
	if gpuComplete {
		run.GPUMs = gpu
	}
	return run, reconcileSuperbench(run)
}

// validateSuperbenchMetaShape checks that the meta JSON carries exactly the
// required keys at the top level and in each nested object, with none of
// them JSON null, BEFORE any typed decode happens. See superbenchMetaKeys for
// why this cannot be left to the typed decode's zero values. It also rejects
// any data trailing the JSON object on the meta line: a plain json.Decode
// into a struct silently stops after the first value and ignores everything
// after it, so trailing bytes must be checked explicitly (dec.Token(),
// requiring io.EOF) rather than left to the typed decode.
func validateSuperbenchMetaShape(raw []byte) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	var top map[string]json.RawMessage
	if err := dec.Decode(&top); err != nil {
		return fmt.Errorf("superbench: meta line: %w", err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return fmt.Errorf("superbench: meta line: trailing data after the JSON object")
	}
	if err := requireExactKeys(top, superbenchMetaKeys, "meta"); err != nil {
		return err
	}

	var adapter map[string]json.RawMessage
	if err := json.Unmarshal(top["adapter"], &adapter); err != nil {
		return fmt.Errorf("superbench: meta.adapter: %w", err)
	}
	if err := requireExactKeys(adapter, superbenchAdapterKeys, "meta.adapter"); err != nil {
		return err
	}

	var zones []map[string]json.RawMessage
	if err := json.Unmarshal(top["zones"], &zones); err != nil {
		return fmt.Errorf("superbench: meta.zones: %w", err)
	}
	for i, z := range zones {
		if err := requireExactKeys(z, superbenchZoneKeys, fmt.Sprintf("meta.zones[%d]", i)); err != nil {
			return err
		}
	}

	var summary []map[string]json.RawMessage
	if err := json.Unmarshal(top["zone_summary"], &summary); err != nil {
		return fmt.Errorf("superbench: meta.zone_summary: %w", err)
	}
	for i, s := range summary {
		if err := requireExactKeys(s, superbenchZoneSummaryKeys, fmt.Sprintf("meta.zone_summary[%d]", i)); err != nil {
			return err
		}
	}
	return nil
}

// requireExactKeys reports an error naming the offending key when m does not
// carry exactly the keys in want, non-null. ctx names the object in the error
// message (e.g. "meta", "meta.adapter", "meta.zones[0]").
func requireExactKeys(m map[string]json.RawMessage, want []string, ctx string) error {
	wantSet := make(map[string]bool, len(want))
	for _, k := range want {
		wantSet[k] = true
		v, ok := m[k]
		if !ok {
			return fmt.Errorf("superbench: %s: missing required key %q", ctx, k)
		}
		if strings.TrimSpace(string(v)) == "null" {
			return fmt.Errorf("superbench: %s: key %q is null", ctx, k)
		}
	}
	for k := range m {
		if !wantSet[k] {
			return fmt.Errorf("superbench: %s: unexpected key %q", ctx, k)
		}
	}
	return nil
}

func validateSuperbenchMeta(m SuperbenchMeta) error {
	switch {
	case m.SchemaVersion != SuperbenchSchemaVersion:
		return fmt.Errorf("superbench: unsupported schema_version %d (this rigbench reads %d)", m.SchemaVersion, SuperbenchSchemaVersion)
	case strings.TrimSpace(m.BuildID) == "":
		return fmt.Errorf("superbench: meta has no build_id")
	case m.ResolutionApplied != m.ResolutionRequested:
		return fmt.Errorf("superbench: resolution_applied %s != resolution_requested %s", m.ResolutionApplied, m.ResolutionRequested)
	case m.VSync != "disabled":
		return fmt.Errorf("superbench: vsync %q, want disabled", m.VSync)
	case m.MaxFPS != 0:
		return fmt.Errorf("superbench: max_fps %d, want 0 (a frame cap)", m.MaxFPS)
	case m.Fullscreen != "exclusive_fullscreen":
		return fmt.Errorf("superbench: fullscreen %q, want exclusive_fullscreen", m.Fullscreen)
	case !superbenchPresets[m.Preset]:
		return fmt.Errorf("superbench: preset %q, want one of low|medium|high|ultra", m.Preset)
	case len(m.Zones) == 0:
		return fmt.Errorf("superbench: meta declares no zones")
	}
	seen := map[string]bool{}
	for _, z := range m.Zones {
		if z.ID == "" || z.ID == SuperbenchTransition || seen[z.ID] {
			return fmt.Errorf("superbench: bad or duplicate zone id %q", z.ID)
		}
		seen[z.ID] = true
	}
	return nil
}

// reconcileSuperbench recomputes each zone's frames and avg fps from the rows
// and compares them with the harness's own zone_summary (spec §7.2) - the same
// idea as the SOTTR adapter reconciling against the game's own summary.
func reconcileSuperbench(run SuperbenchRun) error {
	frames := map[string]int{}
	sum := map[string]float64{}
	for i, f := range run.Trace.Frames {
		if z := run.Zone[i]; z != SuperbenchTransition {
			frames[z]++
			sum[z] += f.FrametimeMs
		}
	}
	declared := map[string]bool{}
	for _, z := range run.Meta.Zones {
		declared[z.ID] = true
	}
	if len(run.Meta.ZoneSummary) != len(run.Meta.Zones) {
		return fmt.Errorf("superbench: zone_summary lists %d zones, meta declares %d", len(run.Meta.ZoneSummary), len(run.Meta.Zones))
	}
	seen := map[string]bool{}
	for _, s := range run.Meta.ZoneSummary {
		if !declared[s.ID] || seen[s.ID] {
			return fmt.Errorf("superbench: zone_summary entry %q is undeclared or repeated", s.ID)
		}
		seen[s.ID] = true
		if frames[s.ID] == 0 {
			return fmt.Errorf("superbench: zone %s has no measured frames", s.ID)
		}
		if frames[s.ID] != s.Frames {
			return fmt.Errorf("superbench: zone %s: zone_summary says %d frames, rows have %d", s.ID, s.Frames, frames[s.ID])
		}
		got := 1000 * float64(frames[s.ID]) / sum[s.ID]
		if s.AvgFPS <= 0 || math.Abs(got-s.AvgFPS)/s.AvgFPS > superbenchReconcileTolerance {
			return fmt.Errorf("superbench: zone %s: zone_summary avg_fps %.3f, rows give %.3f (tolerance %.1f%%)",
				s.ID, s.AvgFPS, got, 100*superbenchReconcileTolerance)
		}
	}
	return nil
}

func superbenchFloat(s string) (float64, error) {
	v, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, fmt.Errorf("not a finite number: %q", s)
	}
	return v, nil
}

// superbenchMetaFromRaw reads just the meta line - for pre-import checks
// (ReportedResolution / ReportedBuild) that must not fail on a bad row.
func superbenchMetaFromRaw(raw []byte) (SuperbenchMeta, bool) {
	first, _, _ := bytes.Cut(raw, []byte("\n"))
	s := strings.TrimRight(string(first), "\r")
	if !strings.HasPrefix(s, superbenchMetaPrefix) {
		return SuperbenchMeta{}, false
	}
	var m SuperbenchMeta
	if err := json.Unmarshal([]byte(strings.TrimPrefix(s, superbenchMetaPrefix)), &m); err != nil {
		return SuperbenchMeta{}, false
	}
	return m, true
}
