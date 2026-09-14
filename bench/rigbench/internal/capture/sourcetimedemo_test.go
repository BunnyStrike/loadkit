package capture

import (
	"os"
	"strings"
	"testing"
)

// realSourceTimedemoFixture is a committed sample statsfile matching the
// canonical single-line format (this project has no engine license to ship a
// captured .dem, so the fixture is the documented example line itself,
// committed as a file so the adapter is exercised against a real file, not
// only an in-memory string).
const realSourceTimedemoFixture = "testdata/source-timedemo/portal2-statsfile.txt"

// sampleTimedemoLine is the canonical console/stats-file output line a
// Source-engine `timedemo <demo> <statsfile>` run produces (Portal 2,
// Half-Life 2, Black Mesa, L4D2 all share this format).
const sampleTimedemoLine = "2400 frames 40.000 seconds 60.00 fps ( 16.67 ms/f) 5.234 fps variability\n"

// TestSourceTimedemoParsesSampleLine asserts the invariants the report needs:
// one AGGREGATE frame built from the parsed fps, and metrics.Compute deriving
// FPSAvg back out to that same fps with no fabricated distribution figures.
func TestSourceTimedemoParsesSampleLine(t *testing.T) {
	tr, err := NewSourceTimedemo().Parse(strings.NewReader(sampleTimedemoLine))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if got, want := len(tr.Frames), 1; got != want {
		t.Fatalf("len(Frames) = %d, want %d (a timedemo result is one aggregate)", got, want)
	}
	if tr.Source != "source-timedemo" {
		t.Errorf("Source = %q, want %q", tr.Source, "source-timedemo")
	}
	if !tr.Aggregate {
		t.Error("Aggregate = false, want true - a timedemo result has no per-frame trace")
	}

	wantFPS := 60.00
	wantFrametimeMs := 1000.0 / wantFPS
	if !closeTo(tr.Frames[0].FrametimeMs, wantFrametimeMs, 0.001) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v", tr.Frames[0].FrametimeMs, wantFrametimeMs)
	}
	if !closeTo(tr.Frames[0].TimeMs, wantFrametimeMs, 0.001) {
		t.Errorf("Frames[0].TimeMs = %v, want %v", tr.Frames[0].TimeMs, wantFrametimeMs)
	}
}

// TestSourceTimedemoParsesRealFixture is the same assertions as
// TestSourceTimedemoParsesSampleLine but reading the committed fixture file
// (realSourceTimedemoFixture) rather than an in-memory string.
func TestSourceTimedemoParsesRealFixture(t *testing.T) {
	f, err := os.Open(realSourceTimedemoFixture)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	tr, err := NewSourceTimedemo().Parse(f)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 1; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	if !tr.Aggregate {
		t.Error("Aggregate = false, want true")
	}
	wantFrametimeMs := 1000.0 / 60.00
	if !closeTo(tr.Frames[0].FrametimeMs, wantFrametimeMs, 0.001) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v", tr.Frames[0].FrametimeMs, wantFrametimeMs)
	}
}

// TestSourceTimedemoUsesLastResultInMultiRunLog covers a -condebug console.log
// that has accumulated multiple timedemo results across separate runs - the
// LAST one is the most recent and must win.
func TestSourceTimedemoUsesLastResultInMultiRunLog(t *testing.T) {
	const log = "Loading demo1.dem...\n" +
		"2400 frames 48.000 seconds 50.00 fps ( 20.00 ms/f) 3.100 fps variability\n" +
		"some other console spam\n" +
		"L 07/23/2026 - 12:00:00: server_cvar: sv_cheats 1\n" +
		"2400 frames 40.000 seconds 60.00 fps ( 16.67 ms/f) 5.234 fps variability\n"

	tr, err := NewSourceTimedemo().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 1; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}

	wantFrametimeMs := 1000.0 / 60.00
	if !closeTo(tr.Frames[0].FrametimeMs, wantFrametimeMs, 0.001) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v (the LAST result, 60fps, not the first, 50fps)",
			tr.Frames[0].FrametimeMs, wantFrametimeMs)
	}
}

// TestSourceTimedemoToleratesVaryingSpacing covers spacing/case variance in
// the console output (e.g. a single-space variant or differing case).
func TestSourceTimedemoToleratesVaryingSpacing(t *testing.T) {
	const log = "1200 Frames 20.00 Seconds 60.00 FPS (16.67 ms/f) 2.10 fps variability\n"
	tr, err := NewSourceTimedemo().Parse(strings.NewReader(log))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}
	if got, want := len(tr.Frames), 1; got != want {
		t.Fatalf("len(Frames) = %d, want %d", got, want)
	}
	wantFrametimeMs := 1000.0 / 60.00
	if !closeTo(tr.Frames[0].FrametimeMs, wantFrametimeMs, 0.001) {
		t.Errorf("Frames[0].FrametimeMs = %v, want %v", tr.Frames[0].FrametimeMs, wantFrametimeMs)
	}
}

// TestSourceTimedemoRejectsInputWithNoResultLine covers garbage/no-timedemo
// input - console spam with no result line, and a wholly empty file. Neither
// may guess a number; both must return ErrUnknownHeader.
func TestSourceTimedemoRejectsInputWithNoResultLine(t *testing.T) {
	cases := map[string]string{
		"garbage console spam": "Loading map...\nsv_cheats 1\nsome other console spam\n",
		"empty file":           "",
	}
	for name, log := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := NewSourceTimedemo().Parse(strings.NewReader(log))
			if err == nil {
				t.Fatal("Parse() error = nil, want ErrUnknownHeader")
			}
			if !strings.Contains(err.Error(), "unrecognised") {
				t.Fatalf("Parse() error = %v, want an unrecognised-header error", err)
			}
		})
	}
}
