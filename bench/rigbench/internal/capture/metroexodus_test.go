package capture

import (
	"os"
	"strings"
	"testing"
)

const realMetroExodusFixture = "testdata/metro-exodus/res_csv-extreme-1080p-rtoff.csv"

// TestMetroExodusParsesRealFixture asserts the invariants the report needs
// against the REAL committed fixture: 3367 per-frame rows, Source and
// Aggregate(=false - this IS per-frame data, unlike alien-isolation/
// source-timedemo) set, TimeMs derived from the cumulative `time` column,
// and FrametimeMs derived from the instantaneous `fps` column.
func TestMetroExodusParsesRealFixture(t *testing.T) {
	f, err := os.Open(realMetroExodusFixture)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	tr, err := NewMetroExodus().Parse(f)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if tr.Source != "metro-exodus" {
		t.Errorf("Source = %q, want %q", tr.Source, "metro-exodus")
	}
	if tr.Aggregate {
		t.Error("Aggregate = true, want false - this format IS per-frame data")
	}
	if got, want := len(tr.Frames), 3367; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}

	if got, want := tr.Frames[0].TimeMs, 0.0; !closeTo(got, want, 1e-6) {
		t.Errorf("Frames[0].TimeMs = %v, want %v", got, want)
	}

	// Frames[1]: fps=43.16298, time=0.023168 (cumulative) -> frametime =
	// 1000/43.16298 ms, per the fixture's header comment in the task spec.
	wantFt1 := 1000.0 / 43.16298
	if got := tr.Frames[1].FrametimeMs; !closeTo(got, wantFt1, 1e-3) {
		t.Errorf("Frames[1].FrametimeMs = %v, want %v", got, wantFt1)
	}
	wantTime1 := 0.023168 * 1000
	if got := tr.Frames[1].TimeMs; !closeTo(got, wantTime1, 1e-3) {
		t.Errorf("Frames[1].TimeMs = %v, want %v", got, wantTime1)
	}

	for i := 1; i < len(tr.Frames); i++ {
		if tr.Frames[i].TimeMs < tr.Frames[i-1].TimeMs {
			t.Fatalf("Frames[%d].TimeMs does not advance monotonically: %v < %v",
				i, tr.Frames[i].TimeMs, tr.Frames[i-1].TimeMs)
		}
	}
}

func TestMetroExodusRejectsUnknownHeader(t *testing.T) {
	_, err := NewMetroExodus().Parse(strings.NewReader("frame, alpha, beta\n0,1,2\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want ErrUnknownHeader (missing fps/time)")
	}
}

func TestMetroExodusParseEmptyFileIsUnknownHeader(t *testing.T) {
	_, err := NewMetroExodus().Parse(strings.NewReader(""))
	if err == nil {
		t.Fatal("Parse() error = nil for an empty file, want ErrUnknownHeader")
	}
}

// TestMetroExodusReorderedHeaderStillMatchesByName proves columns are matched
// by NAME, not fixed offset - the standing rule (mangohud.go, alienisolation.go).
func TestMetroExodusReorderedHeaderStillMatchesByName(t *testing.T) {
	const log = "time, frame, fps\n0,0,50.0\n0.02,1,50.0\n"
	tr, err := NewMetroExodus().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if got, want := tr.Frames[1].FrametimeMs, 20.0; !closeTo(got, want, 1e-6) {
		t.Errorf("Frames[1].FrametimeMs = %v, want %v", got, want)
	}
}

// TestMetroExodusSkipsZeroFPSRow proves a fps<=0 row (would divide by zero)
// is skipped rather than producing an Inf/NaN frametime.
func TestMetroExodusSkipsZeroFPSRow(t *testing.T) {
	const log = "frame, fps, time\n0,50.0,0\n1,0,0.02\n2,50.0,0.04\n"
	tr, err := NewMetroExodus().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d (fps=0 row skipped)", got, want)
	}
}

// TestMetroExodusSkipsImplausiblyLowFPSRow proves a positive-but-tiny fps
// (whose 1000/fps frametime blows past the plausibility ceiling - a glitch, not
// gameplay) is dropped, so it cannot dominate the p99/1%-low/0.1%-low metrics.
// fps 0.05 -> 20000 ms > metroExodusMaxPlausibleFrametimeMs (10000).
func TestMetroExodusSkipsImplausiblyLowFPSRow(t *testing.T) {
	const log = "frame, fps, time\n0,50.0,0\n1,0.05,0.02\n2,50.0,0.04\n"
	tr, err := NewMetroExodus().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d (implausible 20000ms frametime dropped)", got, want)
	}
	// A genuine severe stutter (e.g. 5 fps -> 200 ms), by contrast, must be KEPT.
	const stutter = "frame, fps, time\n0,50.0,0\n1,5.0,0.2\n2,50.0,0.4\n"
	trS, err := NewMetroExodus().Parse(strings.NewReader(stutter))
	if err != nil {
		t.Fatalf("Parse(stutter) error = %v", err)
	}
	if got, want := len(trS.Frames), 3; got != want {
		t.Fatalf("len(Frames) = %d, want %d (a real 200ms stutter must be kept, not hidden)", got, want)
	}
}

// TestMetroExodusAllRowsInvalidErrors proves a file whose header matches but
// every data row is unusable (fps<=0/non-numeric) produces an error instead
// of a silently empty trace.
func TestMetroExodusAllRowsInvalidErrors(t *testing.T) {
	const log = "frame, fps, time\n0,0,0\n1,-5,0.02\n"
	_, err := NewMetroExodus().Parse(strings.NewReader(log))
	if err == nil {
		t.Fatal("Parse() error = nil, want an error - zero valid frames must not produce an empty trace silently")
	}
}

func TestMetroExodusGarbageInputErrors(t *testing.T) {
	_, err := NewMetroExodus().Parse(strings.NewReader("this is not a csv at all\x00\x01binary garbage"))
	if err == nil {
		t.Fatal("Parse() error = nil for garbage input, want an error")
	}
}
