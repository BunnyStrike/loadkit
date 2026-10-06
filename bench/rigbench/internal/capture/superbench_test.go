package capture

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// synthRows: two zones separated by transitions, 10 ms frames, gpu present.
var synthRows = [][]string{
	{"0", "10.0000", "10.0000", "4.0000", "geometry"},
	{"1", "20.0000", "10.0000", "4.0000", "geometry"},
	{"2", "30.0000", "10.0000", "4.0000", "geometry"},
	{"3", "40.0000", "10.0000", "4.0000", "transition"},
	{"4", "50.0000", "10.0000", "4.0000", "transition"},
	{"5", "60.0000", "10.0000", "5.0000", "lights"},
	{"6", "70.0000", "10.0000", "5.0000", "lights"},
	{"7", "80.0000", "10.0000", "5.0000", "lights"},
	{"8", "90.0000", "10.0000", "5.0000", "lights"},
	{"9", "100.0000", "10.0000", "5.0000", "transition"},
}

func synthMeta() map[string]any {
	return map[string]any{
		"schema_version": 1, "build_id": "abc1234", "engine_version": "4.7.2.stable.official.ed1daf0bf",
		"renderer": "forward_plus/vulkan", "preset": "high", "resolution_requested": "2560x1440",
		"resolution_applied": "2560x1440", "vsync": "disabled", "max_fps": 0, "fullscreen": "exclusive_fullscreen",
		"adapter": map[string]any{"name": "GPU", "vendor": "V", "api_version": "1.3"},
		"zones": []any{
			map[string]any{"id": "geometry", "name": "Geometry", "t_start_ms": 0.0, "t_end_ms": 35.0},
			map[string]any{"id": "lights", "name": "Lights", "t_start_ms": 55.0, "t_end_ms": 95.0},
		},
		"warmup_ms": 1200.0, "measured_ms": 100.0, "frame_count": 10,
		"zone_summary": []any{
			map[string]any{"id": "geometry", "frames": 3, "avg_fps": 100.0},
			map[string]any{"id": "lights", "frames": 4, "avg_fps": 100.0},
		},
	}
}

// synth renders a result file; mutate may edit the meta and rows first.
func synth(t *testing.T, mutate func(meta map[string]any, rows [][]string) [][]string) []byte {
	t.Helper()
	meta := synthMeta()
	rows := make([][]string, len(synthRows))
	for i, r := range synthRows {
		rows[i] = append([]string(nil), r...)
	}
	header := "frame,t_ms,frametime_ms,gpu_ms,zone"
	if mutate != nil {
		rows = mutate(meta, rows)
	}
	if h, ok := meta["_header"].(string); ok {
		header = h
		delete(meta, "_header")
	}
	mj, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	var b bytes.Buffer
	fmt.Fprintf(&b, "# superbench-meta: %s\n%s\n", mj, header)
	for _, r := range rows {
		b.WriteString(strings.Join(r, ",") + "\n")
	}
	return b.Bytes()
}

func TestSuperbenchParsesSyntheticFile(t *testing.T) {
	run, err := ParseSuperbench(bytes.NewReader(synth(t, nil)))
	if err != nil {
		t.Fatalf("ParseSuperbench() = %v", err)
	}
	if run.Trace.Source != "superbench/abc1234" {
		t.Errorf("Source = %q, want superbench/abc1234", run.Trace.Source)
	}
	if run.Trace.ToolVersion != "4.7.2.stable.official.ed1daf0bf" || run.Trace.Aggregate {
		t.Errorf("ToolVersion %q Aggregate %v", run.Trace.ToolVersion, run.Trace.Aggregate)
	}
	if len(run.Trace.Frames) != 10 || len(run.Zone) != 10 || len(run.GPUMs) != 10 {
		t.Fatalf("frames %d zones %d gpu %d, want 10 each", len(run.Trace.Frames), len(run.Zone), len(run.GPUMs))
	}
	if run.Trace.Frames[3].TimeMs != 40 || run.Zone[5] != "lights" || run.GPUMs[5] != 5 {
		t.Errorf("row 3/5 wrong: %+v %q %v", run.Trace.Frames[3], run.Zone[5], run.GPUMs[5])
	}
	if len(run.Trace.Extra) != 0 {
		t.Error("gpu_ms must NOT go in Trace.Extra (TelemetryFromTrace would label it MangoHud telemetry)")
	}
	if !strings.HasPrefix(run.MetaLine, "# superbench-meta: ") {
		t.Errorf("MetaLine = %q", run.MetaLine)
	}
}

func TestSuperbenchAdapterInterface(t *testing.T) {
	a := NewSuperbench()
	if a.Name() != "superbench" {
		t.Errorf("Name() = %q", a.Name())
	}
	tr, err := a.Parse(bytes.NewReader(synth(t, nil)))
	if err != nil || len(tr.Frames) != 10 {
		t.Fatalf("Parse() = %d frames, %v", len(tr.Frames), err)
	}
}

func TestSuperbenchMissingGPUMakesGPUNil(t *testing.T) {
	raw := synth(t, func(_ map[string]any, rows [][]string) [][]string { rows[2][3] = ""; return rows })
	run, err := ParseSuperbench(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if run.GPUMs != nil {
		t.Errorf("GPUMs = %v, want nil when any row lacks gpu_ms", run.GPUMs)
	}
}

func TestSuperbenchRejects(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(meta map[string]any, rows [][]string) [][]string
		want   string
	}{
		{"unknown schema", func(m map[string]any, r [][]string) [][]string { m["schema_version"] = 2; return r }, "schema_version"},
		{"no build id", func(m map[string]any, r [][]string) [][]string { m["build_id"] = ""; return r }, "build_id"},
		{"resolution fell back", func(m map[string]any, r [][]string) [][]string { m["resolution_applied"] = "3840x2160"; return r }, "resolution_applied"},
		{"vsync on", func(m map[string]any, r [][]string) [][]string { m["vsync"] = "enabled"; return r }, "vsync"},
		{"frame cap", func(m map[string]any, r [][]string) [][]string { m["max_fps"] = 60; return r }, "max_fps"},
		{"unknown meta field", func(m map[string]any, r [][]string) [][]string { m["bonus"] = 1; return r }, "bonus"},
		{"frame_count mismatch", func(m map[string]any, r [][]string) [][]string { m["frame_count"] = 9; return r }, "frame_count"},
		{"unknown zone label", func(_ map[string]any, r [][]string) [][]string { r[1][4] = "volcano"; return r }, "volcano"},
		{"frame index gap", func(_ map[string]any, r [][]string) [][]string { r[4][0] = "7"; return r }, "frame"},
		{"edited frametime", func(_ map[string]any, r [][]string) [][]string { r[1][2] = "12.0000"; return r }, "t_ms delta"},
		{"summary avg off", func(m map[string]any, r [][]string) [][]string {
			m["zone_summary"].([]any)[0].(map[string]any)["avg_fps"] = 90.0
			return r
		}, "avg_fps"},
		{"summary frames off", func(m map[string]any, r [][]string) [][]string {
			m["zone_summary"].([]any)[0].(map[string]any)["frames"] = 4
			return r
		}, "frames"},
		{"summary missing a zone", func(m map[string]any, r [][]string) [][]string {
			m["zone_summary"] = m["zone_summary"].([]any)[:1]
			return r
		}, "zone_summary"},
		{"header lacks gpu_ms", func(m map[string]any, r [][]string) [][]string {
			m["_header"] = "frame,t_ms,frametime_ms,gpu,zone"
			return r
		}, "gpu_ms"},
		{"missing max_fps", func(m map[string]any, r [][]string) [][]string { delete(m, "max_fps"); return r }, "max_fps"},
		{"missing renderer", func(m map[string]any, r [][]string) [][]string { delete(m, "renderer"); return r }, "renderer"},
		{"null max_fps", func(m map[string]any, r [][]string) [][]string { m["max_fps"] = nil; return r }, "max_fps"},
		{"missing adapter.vendor", func(m map[string]any, r [][]string) [][]string {
			delete(m["adapter"].(map[string]any), "vendor")
			return r
		}, "vendor"},
		{"non-numeric gpu_ms", func(_ map[string]any, r [][]string) [][]string { r[0][3] = "abc"; return r }, "gpu_ms"},
		{"t_ms going backwards", func(_ map[string]any, r [][]string) [][]string { r[1][1] = "5.0000"; return r }, "backwards"},
		{"row with 6 fields", func(_ map[string]any, r [][]string) [][]string {
			r[0] = append(r[0], "extra")
			return r
		}, "wrong number of fields"},
		{"zero data rows", func(_ map[string]any, _ [][]string) [][]string { return nil }, "no frame rows"},
		{"duplicate zone_summary id", func(m map[string]any, r [][]string) [][]string {
			m["zone_summary"].([]any)[1].(map[string]any)["id"] = "geometry"
			return r
		}, "repeated"},
		// Parity with superbench/tools/check_result.py (final review F2/M5).
		{"fullscreen windowed", func(m map[string]any, r [][]string) [][]string { m["fullscreen"] = "windowed"; return r }, "fullscreen"},
		{"preset potato", func(m map[string]any, r [][]string) [][]string { m["preset"] = "potato"; return r }, "preset"},
		{"measured_ms off", func(m map[string]any, r [][]string) [][]string { m["measured_ms"] = 100.01; return r }, "measured_ms"},
		{"header reordered (rows consistent)", func(m map[string]any, r [][]string) [][]string {
			m["_header"] = "frame,t_ms,frametime_ms,zone,gpu_ms"
			for _, row := range r {
				row[3], row[4] = row[4], row[3]
			}
			return r
		}, "header"},
		{"header with whitespace", func(m map[string]any, r [][]string) [][]string {
			m["_header"] = "frame, t_ms,frametime_ms,gpu_ms,zone"
			return r
		}, "header"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := ParseSuperbench(bytes.NewReader(synth(t, c.mutate)))
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("ParseSuperbench() error = %v, want one mentioning %q", err, c.want)
			}
		})
	}
}

// Renderer is deliberately NOT a rejection (CONTRACT.md "Conformance": readers
// stay renderer-agnostic; the harness itself refuses a non-Forward+/Vulkan run
// with exit 7). The adapter records it and surfaces a warning instead.
func TestSuperbenchRendererWarnsButImports(t *testing.T) {
	run, err := ParseSuperbench(bytes.NewReader(synth(t, nil)))
	if err != nil {
		t.Fatal(err)
	}
	if len(run.Warnings) != 0 {
		t.Errorf("forward_plus/vulkan run warned: %v", run.Warnings)
	}
	raw := synth(t, func(m map[string]any, r [][]string) [][]string { m["renderer"] = "mobile/opengl3"; return r })
	run, err = ParseSuperbench(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("a non-forward_plus/vulkan renderer must not be rejected: %v", err)
	}
	if run.Meta.Renderer != "mobile/opengl3" {
		t.Errorf("Meta.Renderer = %q, want it recorded", run.Meta.Renderer)
	}
	if len(run.Warnings) != 1 || !strings.Contains(run.Warnings[0], "mobile/opengl3") {
		t.Errorf("Warnings = %v, want one naming the renderer", run.Warnings)
	}
}

// TestSuperbenchMetaTrailingDataRejected covers the case a synth() mutation
// cannot reach: valid JSON followed by more bytes on the same meta line.
// json.Decoder.Decode stops after the first value and silently ignores
// anything after it, so this must be checked separately (dec.Token() after
// Decode, requiring io.EOF).
func TestSuperbenchMetaTrailingDataRejected(t *testing.T) {
	raw := synth(t, nil)
	line, rest, ok := strings.Cut(string(raw), "\n")
	if !ok {
		t.Fatal("synth() output has no newline")
	}
	tampered := line + " {}" + "\n" + rest
	_, err := ParseSuperbench(strings.NewReader(tampered))
	if err == nil || !strings.Contains(err.Error(), "trailing data") {
		t.Fatalf("ParseSuperbench() error = %v, want one mentioning trailing data", err)
	}
}

func TestSuperbenchNotAMetaLineIsUnknownHeader(t *testing.T) {
	_, err := ParseSuperbench(strings.NewReader("frame,t_ms\n0,1\n"))
	if !errors.Is(err, ErrUnknownHeader) {
		t.Fatalf("err = %v, want ErrUnknownHeader", err)
	}
}

func realSuperbenchFixture(t *testing.T) []byte {
	t.Helper()
	matches, _ := filepath.Glob("testdata/superbench/superbench_*.csv")
	if len(matches) != 1 {
		t.Fatalf("want exactly one committed fixture in testdata/superbench, found %v", matches)
	}
	raw, err := os.ReadFile(matches[0])
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestSuperbenchParsesRealFixture(t *testing.T) {
	run, err := ParseSuperbench(bytes.NewReader(realSuperbenchFixture(t)))
	if err != nil {
		t.Fatalf("real fixture failed to parse: %v", err)
	}
	if len(run.Trace.Frames) != run.Meta.FrameCount || run.Meta.FrameCount == 0 {
		t.Errorf("frames %d vs meta frame_count %d", len(run.Trace.Frames), run.Meta.FrameCount)
	}
	if !strings.HasPrefix(run.Trace.Source, "superbench/") {
		t.Errorf("Source = %q", run.Trace.Source)
	}
}

// Spec §8.3 reconciliation mutation: a meaningful edit to one real row turns
// the import red. Two independent guards are exercised: the per-row
// frametime/t_ms consistency check, and the zone-summary reconciliation.
func TestSuperbenchRealFixtureMutationsAreRejected(t *testing.T) {
	raw := realSuperbenchFixture(t)
	lines := strings.Split(string(raw), "\n")
	row := -1
	for i := 2; i < len(lines); i++ {
		if lines[i] != "" && !strings.HasSuffix(lines[i], ","+SuperbenchTransition) {
			row = i
			break
		}
	}
	if row < 0 {
		t.Fatal("fixture has no zone row")
	}
	edit := func(f func(cols []string)) []byte {
		out := append([]string(nil), lines...)
		cols := strings.Split(out[row], ",")
		f(cols)
		out[row] = strings.Join(cols, ",")
		return []byte(strings.Join(out, "\n"))
	}
	slow := edit(func(c []string) { c[2] = "1000.0000" })
	if _, err := ParseSuperbench(bytes.NewReader(slow)); err == nil {
		t.Error("a zone frame edited to 1000 ms still imported")
	}
	relabel := edit(func(c []string) { c[4] = SuperbenchTransition })
	if _, err := ParseSuperbench(bytes.NewReader(relabel)); err == nil {
		t.Error("a zone frame relabelled as transition still imported")
	}
}

// The headline excludes transition frames (S4 operator decision, 2026-09-23):
// they carry each zone switch's one-off cost. Zone frames keep their order and
// frametimes, and TimeMs is re-accumulated so the span covers exactly the kept frames.
func TestSuperbenchHeadlineTraceExcludesTransitions(t *testing.T) {
	run, err := ParseSuperbench(bytes.NewReader(synth(t, nil)))
	if err != nil {
		t.Fatal(err)
	}
	h := run.HeadlineTrace()
	if len(h.Frames) != 7 {
		t.Fatalf("headline frames = %d, want 7 (10 rows minus 3 transition rows)", len(h.Frames))
	}
	if h.Frames[0].TimeMs != 10 || h.Frames[6].TimeMs != 70 {
		t.Errorf("TimeMs = %v .. %v, want 10 .. 70 (re-accumulated, no transition gap)", h.Frames[0].TimeMs, h.Frames[6].TimeMs)
	}
	if h.Source != run.Trace.Source || len(run.Trace.Frames) != 10 {
		t.Errorf("source %q / full trace %d frames: HeadlineTrace must not alter the run", h.Source, len(run.Trace.Frames))
	}
}

// TestSuperbenchHeadlineTraceDoesNotMutateTheRealFixture is a stronger guard
// than TestSuperbenchHeadlineTraceExcludesTransitions: that test's synthetic
// frametimes are uniform (10ms every row), so a mutant that filters IN PLACE
// (e.g. out.Frames = r.Trace.Frames[:0] then append - reusing the same
// backing array and overwriting it as it goes) still produces the "right"
// counts and TimeMs values by coincidence, even though it has silently
// corrupted run.Trace.Frames for every caller that reads it afterwards (e.g.
// doImport's zone computation, which reads sb.Trace right after this runs).
// The real fixture's frametimes are NOT uniform, so any element-level
// corruption of the original backing array is caught by a full structural
// comparison (reflect.DeepEqual) of a frames snapshot taken before
// HeadlineTrace() runs against the same field read back after.
func TestSuperbenchHeadlineTraceDoesNotMutateTheRealFixture(t *testing.T) {
	run, err := ParseSuperbench(bytes.NewReader(realSuperbenchFixture(t)))
	if err != nil {
		t.Fatal(err)
	}
	before := make([]Frame, len(run.Trace.Frames))
	copy(before, run.Trace.Frames)
	if len(before) == 0 {
		t.Fatal("real fixture has no frames to compare")
	}
	_ = run.HeadlineTrace()
	if !reflect.DeepEqual(before, run.Trace.Frames) {
		t.Fatal("HeadlineTrace() mutated run.Trace.Frames - the raw, sealed trace must be left untouched")
	}
}

func TestReportedResolutionAndBuildForSuperbench(t *testing.T) {
	raw := synth(t, nil)
	if got, ok := ReportedResolution("superbench", raw); !ok || got != "2560x1440" {
		t.Errorf("ReportedResolution = %q, %v", got, ok)
	}
	if got, ok := ReportedBuild("superbench", raw); !ok || got != "abc1234" {
		t.Errorf("ReportedBuild = %q, %v", got, ok)
	}
	if _, ok := ReportedBuild("alien-isolation", raw); ok {
		t.Error("ReportedBuild claimed a build for a format that does not self-report one")
	}
	if _, ok := ReportedBuild("superbench", []byte("not a result")); ok {
		t.Error("ReportedBuild claimed a build from garbage")
	}
}
