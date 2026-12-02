package capture

import (
	"os"
	"strings"
	"testing"
)

const (
	realCyberpunkFrames  = "../../testdata/cyberpunk-benchmark/steammachine-rtlow-1440p-frames.csv"
	realCyberpunkSummary = "../../testdata/cyberpunk-benchmark/steammachine-rtlow-1440p-summary.json"
)

// TestCyberpunkParsesRealFixture asserts the invariants the report needs
// against the REAL committed fixture (the findings log, "benchmark-mode games
// self-report clean per-frame data"): ~3711 frames, every frametime
// plausible, and the trace's implied average fps agrees with summary.json's
// averageFps (57.76768...) within a small tolerance.
func TestCyberpunkParsesRealFixture(t *testing.T) {
	f, err := os.Open(realCyberpunkFrames)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	tr, err := NewCyberpunkBenchmark().Parse(f)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if got, want := len(tr.Frames), 3711; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if tr.Source != "cyberpunk-benchmark" {
		t.Errorf("Source = %q, want %q", tr.Source, "cyberpunk-benchmark")
	}
	if tr.CorruptFrames != 0 {
		t.Errorf("CorruptFrames = %d, want 0 - the real fixture has no known corruption", tr.CorruptFrames)
	}

	for i, fr := range tr.Frames {
		if fr.FrametimeMs <= 0 || fr.FrametimeMs >= 10000 {
			t.Fatalf("Frames[%d].FrametimeMs = %v, not plausible (0 < ft < 10000ms)", i, fr.FrametimeMs)
		}
		if i > 0 && fr.TimeMs < tr.Frames[i-1].TimeMs {
			t.Fatalf("Frames[%d].TimeMs goes backwards: %v < %v", i, fr.TimeMs, tr.Frames[i-1].TimeMs)
		}
	}

	// 1000/frametime should be a sane fps (~50-60 here) - sanity check called
	// out explicitly in the task spec, distinct from the aggregate check
	// below.
	sample := tr.Frames[0]
	if fps := 1000 / sample.FrametimeMs; fps < 20 || fps > 200 {
		t.Errorf("Frames[0] implies %v fps from frametime %v ms - not plausible for this capture", fps, sample.FrametimeMs)
	}

	duration := tr.DurationMs()
	impliedFPS := float64(len(tr.Frames)) / (duration / 1000)
	const wantAvgFPS = 57.76768112182617 // summary.json's averageFps, real fixture
	if !closeTo(impliedFPS, wantAvgFPS, 0.5) {
		t.Errorf("trace-implied avg fps = %v, want ~%v (summary.json averageFps) within 0.5", impliedFPS, wantAvgFPS)
	}
	t.Logf("frames=%d duration=%.2fms implied_fps=%.4f summary_fps=%.4f", len(tr.Frames), duration, impliedFPS, wantAvgFPS)
}

func TestCyberpunkRejectsUnknownHeader(t *testing.T) {
	_, err := NewCyberpunkBenchmark().Parse(strings.NewReader("alpha,beta\n1,2\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want ErrUnknownHeader")
	}
	if !strings.Contains(err.Error(), "unrecognised") {
		t.Fatalf("Parse() error = %v, want an unrecognised-header error", err)
	}
}

// TestCyberpunkReorderedHeaderStillMatchesByName proves columns are matched
// by NAME, not fixed offset (the standing rule) - here "Frame time (ms)"
// moved to a different position than the real fixture uses.
func TestCyberpunkReorderedHeaderStillMatchesByName(t *testing.T) {
	const log = "Frame index, GPU memory (MB), Frame time (ms)\n0, 512, 16.66\n1, 512, 16.70\n"
	tr, err := NewCyberpunkBenchmark().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if got, want := tr.Frames[0].FrametimeMs, 16.66; !closeTo(got, want, 0.001) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v", got, want)
	}
}

func TestCyberpunkFlagsImplausibleFrametime(t *testing.T) {
	const log = "Frame index, Frame time (ms)\n0, 16.66\n1, -5.0\n2, 20000.0\n3, 16.70\n"
	tr, err := NewCyberpunkBenchmark().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 4; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	for i, want := range []bool{false, true, true, false} {
		if got := tr.Frames[i].Corrupt; got != want {
			t.Errorf("Frames[%d].Corrupt = %v, want %v", i, got, want)
		}
	}
	if got, want := tr.CorruptFrames, 2; got != want {
		t.Fatalf("CorruptFrames = %d, want %d", got, want)
	}
	valid := tr.ValidFrames()
	if got, want := len(valid), 2; got != want {
		t.Fatalf("len(ValidFrames()) = %d, want %d", got, want)
	}
}

func TestCyberpunkShortDataRowsAreTolerated(t *testing.T) {
	// Mirrors the real fixture: header names 7 columns, data rows carry only
	// 5 (memory columns absent).
	const log = "Frame index, Frame time (ms), DLSS Frame Generation (ms), FSR3 Frame Generation (ms), " +
		"XeSS Frame Generation (ms), CPU memory (MB), GPU memory (MB)\n" +
		"0, 19.20, 19.20, 19.20, 19.20\n1, 19.24, 19.24, 19.24, 19.24\n"
	tr, err := NewCyberpunkBenchmark().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if got, want := tr.Frames[1].FrametimeMs, 19.24; !closeTo(got, want, 0.001) {
		t.Errorf("Frames[1].FrametimeMs = %v, want %v", got, want)
	}
}

func TestCyberpunkParseEmptyFileIsUnknownHeader(t *testing.T) {
	_, err := NewCyberpunkBenchmark().Parse(strings.NewReader(""))
	if err == nil {
		t.Fatal("Parse() error = nil for an empty file, want ErrUnknownHeader")
	}
}

// --- summary.json ---

func TestParseCyberpunkSummaryRealFixture(t *testing.T) {
	f, err := os.Open(realCyberpunkSummary)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	s, err := ParseCyberpunkSummary(f)
	if err != nil {
		t.Fatalf("ParseCyberpunkSummary() error = %v", err)
	}
	if s.Data.GameVersion != "2.31" {
		t.Errorf("GameVersion = %q, want %q", s.Data.GameVersion, "2.31")
	}
	if got, want := s.Data.AverageFps, 57.76768112182617; !closeTo(got, want, 0.0001) {
		t.Errorf("AverageFps = %v, want %v", got, want)
	}
	if got, want := s.Data.FrameNumber, 3711; got != want {
		t.Errorf("FrameNumber = %d, want %d", got, want)
	}
	if got, want := s.Data.RenderWidth, 2560; got != want {
		t.Errorf("RenderWidth = %d, want %d", got, want)
	}
	if got, want := s.Data.RenderHeight, 1440; got != want {
		t.Errorf("RenderHeight = %d, want %d", got, want)
	}
	if !s.Data.RayTracingEnabled {
		t.Error("RayTracingEnabled = false, want true")
	}
	if s.Data.OsName != "Windows 10 Pro" {
		t.Errorf("OsName = %q, want the Proton-faked %q (never used for attribution - see doc comment)", s.Data.OsName, "Windows 10 Pro")
	}

	settings := s.Data.Settings()
	want := map[string]string{
		"preset":           "RayTracingLow",
		"resolution":       "2560x1440",
		"vsync":            "off",
		"ray_tracing":      "on",
		"upscaler":         "fsr2",
		"upscaler_quality": "0",
	}
	for k, v := range want {
		if got := settings[k]; got != v {
			t.Errorf("Settings()[%q] = %q, want %q", k, got, v)
		}
	}
}

func TestParseCyberpunkSummaryRejectsMalformedJSON(t *testing.T) {
	_, err := ParseCyberpunkSummary(strings.NewReader("{not valid json"))
	if err == nil {
		t.Fatal("ParseCyberpunkSummary() error = nil for malformed JSON, want an error")
	}
}

func TestParseCyberpunkSummaryRejectsWrongShape(t *testing.T) {
	_, err := ParseCyberpunkSummary(strings.NewReader(`{"RootType":"somethingElse","Data":{}}`))
	if err == nil {
		t.Fatal("ParseCyberpunkSummary() error = nil for a document with the wrong RootType, want an error")
	}
}

func TestCyberpunkSummarySettingsUpscalerOff(t *testing.T) {
	d := CyberpunkSummaryData{PresetName: "Low", RenderWidth: 1920, RenderHeight: 1080}
	settings := d.Settings()
	if got, want := settings["upscaler"], "off"; got != want {
		t.Errorf("upscaler = %q, want %q when no upscaler is enabled", got, want)
	}
	if _, ok := settings["upscaler_quality"]; ok {
		t.Error("upscaler_quality present when no upscaler is enabled")
	}
}
