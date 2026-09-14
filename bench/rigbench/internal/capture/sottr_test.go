package capture

import (
	"os"
	"strings"
	"testing"
)

const realSOTTRFixture = "testdata/sottr/frametimes-1440p-highest-vsyncoff.txt"

// TestSOTTRParsesRealFixture asserts the invariants the report needs against
// the REAL committed fixture - a full three-scene 1440p/Highest/vsync-off run
// captured on the Valve Steam Machine 2026-07-30. The file has 12721 data
// rows; the first (Delta=0.000) is the trace origin, not a presented frame,
// so 12720 frames survive.
func TestSOTTRParsesRealFixture(t *testing.T) {
	f, err := os.Open(realSOTTRFixture)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	tr, err := NewSOTTR().Parse(f)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if tr.Source != "sottr" {
		t.Errorf("Source = %q, want %q", tr.Source, "sottr")
	}
	if tr.Aggregate {
		t.Error("Aggregate = true, want false - this format IS per-frame data")
	}
	if got, want := len(tr.Frames), 12720; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}

	// Frames[0] is the fixture's row 2 ("2,10.478,10.478,6400") - row 1 is
	// the Delta=0 origin and must have been dropped.
	if got, want := tr.Frames[0].TimeMs, 10.478; !closeTo(got, want, 1e-6) {
		t.Errorf("Frames[0].TimeMs = %v, want %v (row 1 origin must be dropped)", got, want)
	}
	if got, want := tr.Frames[0].FrametimeMs, 10.478; !closeTo(got, want, 1e-6) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v", got, want)
	}
	// Last row: "12721,157211.234,11.345,5645".
	last := tr.Frames[len(tr.Frames)-1]
	if got, want := last.TimeMs, 157211.234; !closeTo(got, want, 1e-6) {
		t.Errorf("last TimeMs = %v, want %v", got, want)
	}
	if got, want := last.FrametimeMs, 11.345; !closeTo(got, want, 1e-6) {
		t.Errorf("last FrametimeMs = %v, want %v", got, want)
	}

	for i := 1; i < len(tr.Frames); i++ {
		if tr.Frames[i].TimeMs < tr.Frames[i-1].TimeMs {
			t.Fatalf("Frames[%d].TimeMs does not advance monotonically: %v < %v",
				i, tr.Frames[i].TimeMs, tr.Frames[i-1].TimeMs)
		}
	}
}

// TestSOTTRAgreesWithGameReportedAverage is the anti-fabrication check that
// matters most: the game writes its OWN summary next to this log
// ("Average FPS: 80.9" in SOTTR_steamdeck_2026-07-30_15.55.59.txt, the same
// run as the fixture). If our parse of the frametime column disagreed with
// the game's own arbiter, the number we publish would be ours, not the
// machine's. The two must reconcile - here to 0.05 fps.
//
// This also cross-checks the file's two columns against each other: the
// cumulative `Time (ms)` span and the summed `Delta (ms)` column are the same
// measurement told two ways and agree to 0.1ms across all five captured runs.
func TestSOTTRAgreesWithGameReportedAverage(t *testing.T) {
	f, err := os.Open(realSOTTRFixture)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	tr, err := NewSOTTR().Parse(f)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	var sum float64
	for _, fr := range tr.ValidFrames() {
		sum += fr.FrametimeMs
	}
	avgFPS := 1000.0 / (sum / float64(len(tr.ValidFrames())))

	const gameReported = 80.9 // read out of the game's own summary file
	if !closeTo(avgFPS, gameReported, 0.05) {
		t.Errorf("computed average = %.3f fps, game's own summary says %.1f fps - "+
			"a disagreement here means we would publish a number the game did not measure",
			avgFPS, gameReported)
	}

	// Sum of deltas must reconstruct the cumulative-time span.
	span := tr.Frames[len(tr.Frames)-1].TimeMs - tr.Frames[0].TimeMs
	if !closeTo(sum-tr.Frames[0].FrametimeMs, span, 0.5) {
		t.Errorf("summed Delta column (%.1fms) does not reconstruct the Time span (%.1fms)", sum, span)
	}
}

func TestSOTTRRejectsUnknownHeader(t *testing.T) {
	_, err := NewSOTTR().Parse(strings.NewReader("Frame, alpha, beta\n1,0,0\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want ErrUnknownHeader (missing Time/Delta)")
	}
}

func TestSOTTRParseEmptyFileIsUnknownHeader(t *testing.T) {
	_, err := NewSOTTR().Parse(strings.NewReader(""))
	if err == nil {
		t.Fatal("Parse() error = nil for an empty file, want ErrUnknownHeader")
	}
}

// TestSOTTRReorderedHeaderStillMatchesByName proves columns are matched by
// NAME, not fixed offset - the standing rule (mangohud.go, alienisolation.go,
// metroexodus.go). The real header also carries stray spaces
// ("Delta (ms) ", " Time (ms)"), so matching must trim and fold case.
func TestSOTTRReorderedHeaderStillMatchesByName(t *testing.T) {
	const log = "DELTA (MS),Memory (mb) , Frame,time (ms)\n20.0,100,1,0\n25.0,100,2,25\n"
	tr, err := NewSOTTR().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if got, want := tr.Frames[0].FrametimeMs, 20.0; !closeTo(got, want, 1e-6) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v", got, want)
	}
	if got, want := tr.Frames[1].TimeMs, 25.0; !closeTo(got, want, 1e-6) {
		t.Errorf("Frames[1].TimeMs = %v, want %v", got, want)
	}
}

// TestSOTTRDropsOriginRow proves the Delta=0 first row (the trace origin, not
// a presented frame) is dropped rather than contributing a 0ms/infinite-fps
// frame to the metrics.
func TestSOTTRDropsOriginRow(t *testing.T) {
	const log = "Frame, Time (ms), Delta (ms) , Memory (mb)\n1, 0.000, 0.000,3699\n2,10.0,10.0,6400\n"
	tr, err := NewSOTTR().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 1; got != want {
		t.Fatalf("len(Frames) = %d, want %d (the Delta=0 origin row must be dropped)", got, want)
	}
}

// TestSOTTRDropsLoadPauseButKeepsRealStutter guards the failure mode this
// game actually exhibits: SOTTR's PER-SCENE logs put the level-load time
// (377405.06 ms on the captured run) in the frame_time column, which is why
// the game's own summary reports "Min FPS: 0.0". A load pause is not a
// presented frame and must never reach the percentile lows - while a genuine
// severe stutter must be KEPT, since hiding it would understate how badly a
// machine ran.
func TestSOTTRDropsLoadPauseButKeepsRealStutter(t *testing.T) {
	const loadPause = "Frame, Time (ms), Delta (ms) , Memory (mb)\n1,0,377405.0625,3699\n2,377415,10.0,6400\n3,377425,10.0,6400\n"
	tr, err := NewSOTTR().Parse(strings.NewReader(loadPause))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 2; got != want {
		t.Fatalf("len(Frames) = %d, want %d (the 377-second load pause must be dropped)", got, want)
	}

	const stutter = "Frame, Time (ms), Delta (ms) , Memory (mb)\n1,0,10.0,6400\n2,200,200.0,6400\n3,210,10.0,6400\n"
	trS, err := NewSOTTR().Parse(strings.NewReader(stutter))
	if err != nil {
		t.Fatalf("Parse(stutter) error = %v", err)
	}
	if got, want := len(trS.Frames), 3; got != want {
		t.Fatalf("len(Frames) = %d, want %d (a real 200ms stutter must be kept, not hidden)", got, want)
	}
}

// TestSOTTRAllRowsInvalidErrors proves a file whose header matches but whose
// every data row is unusable produces an error instead of a silently empty
// trace.
func TestSOTTRAllRowsInvalidErrors(t *testing.T) {
	const log = "Frame, Time (ms), Delta (ms) , Memory (mb)\n1,0,0,3699\n2,10,-5,6400\n"
	_, err := NewSOTTR().Parse(strings.NewReader(log))
	if err == nil {
		t.Fatal("Parse() error = nil, want an error - zero valid frames must not produce an empty trace silently")
	}
}

func TestSOTTRGarbageInputErrors(t *testing.T) {
	_, err := NewSOTTR().Parse(strings.NewReader("this is not a csv at all\x00\x01binary garbage"))
	if err == nil {
		t.Fatal("Parse() error = nil for garbage input, want an error")
	}
}
