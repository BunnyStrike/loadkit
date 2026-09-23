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
)

var superbenchHeader = []string{"frame", "t_ms", "frametime_ms", "gpu_ms", "zone"}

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
	dec := json.NewDecoder(strings.NewReader(strings.TrimPrefix(first, superbenchMetaPrefix)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&run.Meta); err != nil {
		return run, fmt.Errorf("superbench: meta line: %w", err)
	}
	if err := validateSuperbenchMeta(run.Meta); err != nil {
		return run, err
	}

	cr := csv.NewReader(br)
	cr.FieldsPerRecord = len(superbenchHeader)
	header, err := cr.Read()
	if err != nil {
		return run, fmt.Errorf("%w: %v", ErrUnknownHeader, err)
	}
	col := map[string]int{}
	for i, name := range header {
		col[strings.TrimSpace(name)] = i
	}
	for _, want := range superbenchHeader {
		if _, ok := col[want]; !ok {
			return run, fmt.Errorf("%w: header %v lacks %q", ErrUnknownHeader, header, want)
		}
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
	if gpuComplete {
		run.GPUMs = gpu
	}
	return run, reconcileSuperbench(run)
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
