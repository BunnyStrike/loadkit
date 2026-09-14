package capture

import (
	"os"
	"strings"
	"testing"
)

const realAlienIsolationFixture = "testdata/alien-isolation/benchmark-2560x1440-vsync-capped.csv"

// TestAlienIsolationParsesRealFixture asserts the invariants the report needs
// against the REAL committed fixture: 5 scene frames (the Summary row,
// blank rows, and the Engine Settings readback all excluded), Source and
// Aggregate set, and each scene's frametime plausible for a 60fps-capped
// benchmark.
func TestAlienIsolationParsesRealFixture(t *testing.T) {
	f, err := os.Open(realAlienIsolationFixture)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	tr, err := NewAlienIsolation().Parse(f)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if got, want := len(tr.Frames), 5; got != want {
		t.Fatalf("len(Frames) = %d, want %d (5 scene rows - Summary/blank/settings rows excluded)", got, want)
	}
	if tr.Source != "alien-isolation" {
		t.Errorf("Source = %q, want %q", tr.Source, "alien-isolation")
	}
	if !tr.Aggregate {
		t.Error("Aggregate = false, want true - this format has no per-frame trace")
	}
	if tr.CorruptFrames != 0 {
		t.Errorf("CorruptFrames = %d, want 0", tr.CorruptFrames)
	}

	wantScenes := []string{"tessellation", "lab_room_flyby", "volumetric_light", "large_shadowcaster", "lab_room"}
	wantFrametimes := []float64{16.67, 16.67, 16.67, 16.67, 16.67}
	for i, fr := range tr.Frames {
		if !closeTo(fr.FrametimeMs, wantFrametimes[i], 0.001) {
			t.Errorf("Frames[%d].FrametimeMs = %v, want %v (%s)", i, fr.FrametimeMs, wantFrametimes[i], wantScenes[i])
		}
		if i > 0 && fr.TimeMs <= tr.Frames[i-1].TimeMs {
			t.Errorf("Frames[%d].TimeMs does not advance: %v <= %v", i, fr.TimeMs, tr.Frames[i-1].TimeMs)
		}
	}
}

func TestAlienIsolationRejectsUnknownHeader(t *testing.T) {
	_, err := NewAlienIsolation().Parse(strings.NewReader("alpha,beta\n1,2\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want ErrUnknownHeader")
	}
	if !strings.Contains(err.Error(), "unrecognised") {
		t.Fatalf("Parse() error = %v, want an unrecognised-header error", err)
	}
}

func TestAlienIsolationParseEmptyFileIsUnknownHeader(t *testing.T) {
	_, err := NewAlienIsolation().Parse(strings.NewReader(""))
	if err == nil {
		t.Fatal("Parse() error = nil for an empty file, want ErrUnknownHeader")
	}
}

// TestAlienIsolationReorderedHeaderStillMatchesByName proves columns are
// matched by NAME, not fixed offset (the standing rule - see cyberpunk_test.go's
// equivalent).
func TestAlienIsolationReorderedHeaderStillMatchesByName(t *testing.T) {
	const log = "Benchmark Name,Max FPS,Average Frame Time(ms)\nscene_a,66.0,16.67\nscene_b,61.0,16.70\n"
	tr, err := NewAlienIsolation().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if got, want := tr.Frames[0].FrametimeMs, 16.67; !closeTo(got, want, 0.001) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v", got, want)
	}
}

func TestAlienIsolationSkipsSummaryAndBlankRows(t *testing.T) {
	const log = "Average Frame Time(ms),Min Frame Time(ms),Average FPS,Max FPS,Benchmark Name\r\n" +
		"16.67,15.15,60.00,66.01,tessellation\r\n" +
		",,,,\r\n" +
		"16.67,15.15,60.00,66.01,Summary\r\n" +
		",,,,\r\n" +
		"Engine Settings,,,,\r\n"
	tr, err := NewAlienIsolation().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 1; got != want {
		t.Fatalf("len(Frames) = %d, want %d (only the tessellation scene row - Summary/blank/Engine Settings excluded)", got, want)
	}
}

func TestAlienIsolationGarbageInputErrors(t *testing.T) {
	_, err := NewAlienIsolation().Parse(strings.NewReader("this is not a csv at all\x00\x01binary garbage"))
	if err == nil {
		t.Fatal("Parse() error = nil for garbage input, want an error")
	}
}
