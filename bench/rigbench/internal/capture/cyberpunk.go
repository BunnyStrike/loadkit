package capture

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
)

// cyberpunkFrametimeCol is the frames.csv header name for the per-frame
// present time (the findings log, "benchmark-mode games self-report clean
// per-frame data"; fixture:
// testdata/cyberpunk-benchmark/steammachine-rtlow-1440p-frames.csv). Matched
// by NAME, not fixed column offset - the standing rule (see mangohud.go) - a
// game patch could reorder or add columns. This one already varies row to
// row in a different way: the header carries 7 names ("Frame index, Frame
// time (ms), DLSS Frame Generation (ms), FSR3 Frame Generation (ms), XeSS
// Frame Generation (ms), CPU memory (MB), GPU memory (MB)") but the data
// rows carry only 5 fields - the two memory columns are absent from every
// data row in the real fixture, not just occasionally missing. Matching by
// name and tolerating short rows (see Parse below) handles both.
const cyberpunkFrametimeCol = "frame time (ms)"

// cyberpunkMaxPlausibleFrametimeMs is a broad defensive ceiling on a single
// frame's reported present time, NOT a targeted corruption detector like
// mangohud.go's isCorruptFrametime/isImplausibleForSpan. Those exist because
// MangoHud has a DIAGNOSED bug (the findings log, "MangoHud absolute-clock leak")
// with a known signature to check for. Cyberpunk's benchmark writer has shown
// no equivalent corruption - it IS the benchmark's own authoritative
// measurement, not a shared log format several tools write into - so there is
// no specific failure mode to build a rule around. This constant only rejects
// the physically absurd (a negative interval, or a "frame" that supposedly
// took ten seconds): no real presented frame, however bad a stutter, is
// plausibly longer than this.
const cyberpunkMaxPlausibleFrametimeMs = 10000

type cyberpunkBenchmark struct{}

// NewCyberpunkBenchmark returns the adapter for Cyberpunk 2077's own
// benchmark-mode frames.csv output.
func NewCyberpunkBenchmark() Adapter { return cyberpunkBenchmark{} }

func (cyberpunkBenchmark) Name() string { return "cyberpunk-benchmark" }

// Parse turns a Cyberpunk benchmark frames.csv into a Trace.
//
// TimeMs (elapsed) has no source column in this format - unlike MangoHud's
// log, which carries its own trustworthy absolute "elapsed" field (trace.go).
// It is reconstructed here as the running cumulative sum of FrametimeMs, so
// Frames[i].TimeMs is "elapsed time when frame i finished presenting". This
// is the convention Trace.DurationMs()/metrics.Compute already assume
// (Frames[last].TimeMs - Frames[0].TimeMs): with N points there are only N-1
// gaps between them, so that difference structurally excludes exactly one
// frame's own interval (here, the first frame's - Frames[0].TimeMs is its OWN
// frametime, not 0) no matter which cumulative convention is chosen. Verified
// against the real fixture: this yields fps_avg agreeing with summary.json's
// averageFps to within ~0.03% (3711 frames, one frame's worth of ~17ms
// against a ~64.2s span) - see cyberpunk_test.go.
func (cyberpunkBenchmark) Parse(r io.Reader) (Trace, error) {
	tr := Trace{Source: "cyberpunk-benchmark", Extra: map[string][]float64{}}

	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1 // data rows are legitimately shorter than the header - see cyberpunkFrametimeCol's doc
	all, err := cr.ReadAll()
	if err != nil {
		return tr, err
	}
	if len(all) == 0 {
		return tr, ErrUnknownHeader
	}
	header := all[0]
	rows := all[1:]

	ftCol := -1
	for i, name := range header {
		if strings.EqualFold(strings.TrimSpace(name), cyberpunkFrametimeCol) {
			ftCol = i
			break
		}
	}
	if ftCol == -1 {
		return tr, fmt.Errorf("%w: header %v", ErrUnknownHeader, header)
	}

	var cum float64
	for n, row := range rows {
		if len(row) <= ftCol {
			continue // trailing partial row from a killed capture
		}
		raw := strings.TrimSpace(row[ftCol])
		ft, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			return tr, fmt.Errorf("row %d: frametime %q: %w", n, raw, err)
		}

		frame := Frame{FrametimeMs: ft}
		if isImplausibleCyberpunkFrametime(ft) {
			frame.Corrupt = true
			tr.CorruptFrames++
			// Deliberately NOT folded into cum below: TimeMs must stay a
			// trustworthy elapsed axis even on the one implausible row,
			// exactly as MangoHud's own "elapsed" column stays trustworthy
			// through its absolute-clock-leak bug (trace.go) - a fabricated
			// interval must never leak into the metric everything else
			// (DurationMs, FPSAvg) is built from.
		} else {
			cum += ft
		}
		frame.TimeMs = cum
		tr.Frames = append(tr.Frames, frame)
	}

	return tr, nil
}

func isImplausibleCyberpunkFrametime(ft float64) bool {
	return ft <= 0 || ft > cyberpunkMaxPlausibleFrametimeMs || math.IsNaN(ft) || math.IsInf(ft, 0)
}

// CyberpunkSummaryData is the "Data" object inside a Cyberpunk benchmark
// summary.json (the findings log, "summary.json is richer than MangoHud"; fixture:
// testdata/cyberpunk-benchmark/steammachine-rtlow-1440p-summary.json). Only
// the fields this project actually consumes are declared - encoding/json
// ignores the rest (DLSSPreset, DRSEnabled, gpuMemory, ...) rather than
// rejecting them. That is deliberate and different from rigbench's OWN
// manifest/metrics/profile schemas (schema/v1/*.json), which are closed
// contracts rigbench publishes: this struct reads THIRD-PARTY data rigbench
// does not control the shape of, so an unrecognised field here must never be
// fatal - a game patch adding a field must not break every future import.
type CyberpunkSummaryData struct {
	GameVersion string  `json:"gameVersion"`
	AverageFps  float64 `json:"averageFps"`
	MinFps      float64 `json:"minFps"`
	MaxFps      float64 `json:"maxFps"`
	Time        float64 `json:"time"`
	FrameNumber int     `json:"frameNumber"`

	PresetName   string `json:"presetName"`
	RenderWidth  int    `json:"renderWidth"`
	RenderHeight int    `json:"renderHeight"`
	VerticalSync bool   `json:"verticalSync"`

	RayTracingEnabled bool `json:"rayTracingEnabled"`

	DLSSEnabled bool `json:"DLSSEnabled"`
	DLSSQuality int  `json:"DLSSQuality"`
	FSR2Enabled bool `json:"FSR2Enabled"`
	FSR2Quality int  `json:"FSR2Quality"`
	FSR3Enabled bool `json:"FSR3Enabled"`
	FSR3Quality int  `json:"FSR3Quality"`
	FSR4Enabled bool `json:"FSR4Enabled"`
	FSR4Quality int  `json:"FSR4Quality"`
	XeSSEnabled bool `json:"XeSSEnabled"`
	XeSSQuality int  `json:"XeSSQuality"`

	GpuName string `json:"gpuName"`
	CpuName string `json:"cpuName"`

	// OsName is Proton's FAKED guest OS ("Windows 10 Pro" in the real
	// fixture), never the real host (the findings log, "GOTCHA: the game reports
	// a Proton-faked OS" - the third tool observed doing this, after
	// MangoHud's "Steam Runtime 3 (sniper)" preamble and Proton itself).
	// Kept here for completeness/logging only - NEVER read for device or
	// platform attribution. That always comes from platform.Detect.
	OsName string `json:"osName"`
}

// CyberpunkSummary is the top-level shape of a Cyberpunk benchmark
// summary.json.
type CyberpunkSummary struct {
	RootType string               `json:"RootType"`
	Data     CyberpunkSummaryData `json:"Data"`
}

// wantCyberpunkSummaryRootType is the only RootType a real benchmark
// summary.json has been observed to carry. Checked so a caller pointing
// --summary at some other, unrelated JSON file (which would otherwise decode
// "successfully" into an all-zero CyberpunkSummary and silently produce a
// bogus native_score of 0) is refused instead.
const wantCyberpunkSummaryRootType = "worldBenchmarkSummary"

// ParseCyberpunkSummary parses a Cyberpunk benchmark summary.json. Rejects
// malformed JSON, and rejects a document that parses as JSON but is not
// shaped like a benchmark summary - never partially salvages either, the
// same discipline Parse (above) applies to frames.csv.
func ParseCyberpunkSummary(r io.Reader) (CyberpunkSummary, error) {
	var s CyberpunkSummary
	dec := json.NewDecoder(r)
	if err := dec.Decode(&s); err != nil {
		return CyberpunkSummary{}, fmt.Errorf("cyberpunk summary: %w", err)
	}
	if s.RootType != wantCyberpunkSummaryRootType {
		return CyberpunkSummary{}, fmt.Errorf(
			"cyberpunk summary: RootType %q, want %q - this does not look like a benchmark summary.json",
			s.RootType, wantCyberpunkSummaryRootType)
	}
	return s, nil
}

// Settings converts the summary's settings fields into the same
// map[string]string vocabulary --settings/parseSettings uses
// (cmd/rigbench/import.go: resolution=WxH, not renderWidth/renderHeight) -
// so a summary-derived manifest and an operator-typed one read the same way.
// Covers exactly what the spec calls out as feeding the manifest: preset,
// resolution, upscaler+quality, ray tracing, vsync.
func (d CyberpunkSummaryData) Settings() map[string]string {
	out := map[string]string{
		"preset":      d.PresetName,
		"resolution":  fmt.Sprintf("%dx%d", d.RenderWidth, d.RenderHeight),
		"vsync":       onOff(d.VerticalSync),
		"ray_tracing": onOff(d.RayTracingEnabled),
	}
	if name, quality, ok := d.upscaler(); ok {
		out["upscaler"] = name
		out["upscaler_quality"] = strconv.Itoa(quality)
	} else {
		out["upscaler"] = "off"
	}
	return out
}

// upscaler reports which upscaler the summary says was enabled and its raw
// quality index. At most one of DLSS/FSR2/FSR3/FSR4/XeSS is expected enabled
// at once; if the summary somehow reports more than one, the first match
// below wins - this function only reports what the game already claims, it
// never adjudicates between conflicting claims.
//
// The quality field is recorded as the RAW INDEX the summary reports
// (e.g. FSR2Quality=0 in the real fixture), not a decoded name like "Auto" or
// "Quality" - Cyberpunk's summary.json does not document that enum's mapping
// anywhere this project has read, and guessing one would be exactly the kind
// of fabricated figure the project's own citation discipline (the findings log,
// "a citation is a number you read") forbids.
func (d CyberpunkSummaryData) upscaler() (name string, quality int, ok bool) {
	switch {
	case d.DLSSEnabled:
		return "dlss", d.DLSSQuality, true
	case d.FSR2Enabled:
		return "fsr2", d.FSR2Quality, true
	case d.FSR3Enabled:
		return "fsr3", d.FSR3Quality, true
	case d.FSR4Enabled:
		return "fsr4", d.FSR4Quality, true
	case d.XeSSEnabled:
		return "xess", d.XeSSQuality, true
	default:
		return "", 0, false
	}
}

func onOff(b bool) string {
	if b {
		return "on"
	}
	return "off"
}
