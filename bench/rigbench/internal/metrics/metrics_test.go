package metrics

import (
	"math"
	"os"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capture"
)

// steady builds a trace of n frames all at the same frametime.
func steady(n int, ftMs float64) capture.Trace {
	tr := capture.Trace{Source: "test"}
	t := 0.0
	for i := 0; i < n; i++ {
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: t, FrametimeMs: ftMs})
		t += ftMs
	}
	return tr
}

func TestSteady60FPS(t *testing.T) {
	m := Compute(steady(1000, 16.6667))
	if !closeTo(m.FPSAvg, 60, 0.1) {
		t.Errorf("FPSAvg = %v, want ~60", m.FPSAvg)
	}
	if !closeTo(m.FPS1PercentLow, 60, 0.1) {
		t.Errorf("FPS1PercentLow = %v, want ~60 on a perfectly steady trace", m.FPS1PercentLow)
	}
	if m.StutterPct != 0 {
		t.Errorf("StutterPct = %v, want 0", m.StutterPct)
	}
	if !closeTo(m.PacingMs, 0, 0.0001) {
		t.Errorf("PacingMs = %v, want 0", m.PacingMs)
	}
}

// TestOnePercentLowDefinition pins the definition from spec §B1:
// 1% low = 1000 / mean(slowest 1% of frametimes).
func TestOnePercentLowDefinition(t *testing.T) {
	tr := steady(990, 10) // 990 frames at 10ms
	for i := 0; i < 10; i++ {
		tr.Frames = append(tr.Frames, capture.Frame{FrametimeMs: 100})
	}
	// 1000 frames total; slowest 1% = the 10 frames at 100ms; mean = 100ms.
	m := Compute(tr)
	if !closeTo(m.FPS1PercentLow, 10, 0.01) {
		t.Errorf("FPS1PercentLow = %v, want 10 (1000/100ms)", m.FPS1PercentLow)
	}
}

func TestStutterAndStreak(t *testing.T) {
	tr := steady(500, 10)
	// three consecutive frames at 5x the median
	for i := 200; i < 203; i++ {
		tr.Frames[i].FrametimeMs = 50
	}
	m := Compute(tr)
	if m.StutterPct <= 0 {
		t.Errorf("StutterPct = %v, want > 0", m.StutterPct)
	}
	if m.LongestBadStreak != 3 {
		t.Errorf("LongestBadStreak = %d, want 3", m.LongestBadStreak)
	}
}

func TestEmptyTraceIsZeroNotPanic(t *testing.T) {
	m := Compute(capture.Trace{})
	if m.FrameCount != 0 || m.FPSAvg != 0 {
		t.Errorf("empty trace produced %+v, want zero value", m)
	}
}

func closeTo(a, b, tol float64) bool {
	d := a - b
	if d < 0 {
		d = -d
	}
	return d <= tol
}

// TestCorruptFramesExcludedFromLows is the regression test for the failure
// mode documented in the findings log and internal/capture/trace.go: MangoHud
// intermittently writes its ~11.3-hour absolute monotonic clock into the
// frametime column instead of a per-frame delta. On the real fixture that is
// 7 corrupt rows out of 8631 - and fps_0p1pct_low is defined as the mean of
// the slowest 0.1% of frames, which for 8631 frames is exactly 8 rows. If
// Compute ever iterated tr.Frames instead of tr.ValidFrames(), those 7
// fictional ~40,700,000ms "frames" would swamp the slowest-percentile
// buckets and both fps_1pct_low and fps_0p1pct_low would collapse to
// approximately 0.00003 fps - a catastrophic, entirely fabricated stutter
// reported on what is in fact a smooth ~144fps capture.
//
// This test builds a trace with the same shape (8631 frames, 7 corrupt,
// same magnitude of corruption) synthetically, so it does not depend on the
// real fixture files, and asserts the lows stay plausible.
func TestCorruptFramesExcludedFromLows(t *testing.T) {
	const total = 8631
	const ftMs = 6.94 // ~144 fps
	corruptAt := map[int]bool{100: true, 500: true, 1000: true, 2000: true, 4164: true, 6000: true, 7781: true}

	tr := capture.Trace{Source: "test"}
	tm := 0.0
	for i := 0; i < total; i++ {
		f := capture.Frame{TimeMs: tm, FrametimeMs: ftMs}
		if corruptAt[i] {
			// Mirrors the real leak: TimeMs (elapsed) advances normally -
			// corruption never touches it - but FrametimeMs is the absolute
			// monotonic clock in milliseconds (~11.3h), not a delta.
			f.FrametimeMs = 40_700_000 + float64(i)*1000
			f.Corrupt = true
			tr.CorruptFrames++
		}
		tr.Frames = append(tr.Frames, f)
		tm += ftMs
	}

	if len(corruptAt) != 7 || tr.CorruptFrames != 7 {
		t.Fatalf("test setup: want 7 corrupt frames, got %d", tr.CorruptFrames)
	}

	m := Compute(tr)

	if m.FrameCount != total-7 {
		t.Errorf("FrameCount = %d, want %d (corrupt frames excluded)", m.FrameCount, total-7)
	}
	if m.CorruptFrames != 7 {
		t.Errorf("CorruptFrames = %d, want 7", m.CorruptFrames)
	}
	// Plausible ~144fps figures, nowhere near the ~0.00003fps the bug would
	// produce by averaging in the corrupt rows' ~40,700,000ms cells.
	if m.FPS1PercentLow < 100 || m.FPS1PercentLow > 200 {
		t.Errorf("FPS1PercentLow = %v, want a plausible ~144fps figure, not near zero", m.FPS1PercentLow)
	}
	if m.FPS01PercentLow < 100 || m.FPS01PercentLow > 200 {
		t.Errorf("FPS01PercentLow = %v, want a plausible ~144fps figure, not near zero", m.FPS01PercentLow)
	}
}

// TestFPSAvgCountsAllFrames pins the throughput/distribution split: FPSAvg
// must count every presented frame (tr.Frames), including corrupt ones,
// over the trace's full elapsed span - not just tr.ValidFrames() the way
// every other figure in Metrics does. A corrupt frame was still genuinely
// presented; only its FrametimeMs cell is garbage, and DurationMs is built
// from the untouched elapsed column, so both sides of the FPSAvg division
// already share the same "all presented frames" population.
//
// The corruption rate here is 20% - large enough that computing FPSAvg from
// the valid-only count (800 frames) instead of the total (1000 frames) over
// the same ~9.99s span would give ~80 fps instead of ~100 fps, a difference
// no reasonable tolerance could hide. A test with a token 1-2 corrupt frames
// would pass under either (right or wrong) implementation, which proves
// nothing.
func TestFPSAvgCountsAllFrames(t *testing.T) {
	const total = 1000
	const ftMs = 10.0      // 100 fps if every frame were valid
	const corruptEvery = 5 // 200 of 1000 frames corrupt = 20%

	tr := capture.Trace{Source: "test"}
	tm := 0.0
	for i := 0; i < total; i++ {
		f := capture.Frame{TimeMs: tm, FrametimeMs: ftMs}
		if i%corruptEvery == 0 {
			// Elapsed (TimeMs) is untouched by the bug - only FrametimeMs is
			// clobbered - so tm keeps advancing by the real per-frame interval.
			f.FrametimeMs = 40_700_000 + float64(i)*1000
			f.Corrupt = true
			tr.CorruptFrames++
		}
		tr.Frames = append(tr.Frames, f)
		tm += ftMs
	}

	const wantCorrupt = total / corruptEvery
	if tr.CorruptFrames != wantCorrupt {
		t.Fatalf("test setup: want %d corrupt frames, got %d", wantCorrupt, tr.CorruptFrames)
	}

	m := Compute(tr)

	if m.FrameCount != total-wantCorrupt {
		t.Errorf("FrameCount = %d, want %d (valid frames only)", m.FrameCount, total-wantCorrupt)
	}
	if m.CorruptFrames != wantCorrupt {
		t.Errorf("CorruptFrames = %d, want %d", m.CorruptFrames, wantCorrupt)
	}

	wantDurationMs := float64(total-1) * ftMs // 9990ms
	if !closeTo(m.DurationMs, wantDurationMs, 0.01) {
		t.Fatalf("DurationMs = %v, want %v", m.DurationMs, wantDurationMs)
	}

	wantFPSAvgAllFrames := float64(total) / (wantDurationMs / 1000)              // ~100.1
	wrongFPSAvgValidOnly := float64(total-wantCorrupt) / (wantDurationMs / 1000) // ~80.08

	if !closeTo(m.FPSAvg, wantFPSAvgAllFrames, 0.1) {
		t.Errorf("FPSAvg = %v, want %v (all %d frames / %v s)", m.FPSAvg, wantFPSAvgAllFrames, total, wantDurationMs/1000)
	}
	if closeTo(m.FPSAvg, wrongFPSAvgValidOnly, 1.0) {
		t.Errorf("FPSAvg = %v landed near the valid-frames-only figure %v - corrupt frames must count toward throughput", m.FPSAvg, wrongFPSAvgValidOnly)
	}
}

// TestAggregateTraceSkipsDistributionFigures pins the aggregate-result
// contract (capture/trace.go's Trace.Aggregate doc): a trace whose Frames are
// per-scene/per-run AGGREGATE values (e.g. Alien: Isolation's benchmark CSV -
// see capture/alienisolation.go) still yields a meaningful FPSAvg, but every
// distribution figure - there is no per-frame data to derive them from - must
// stay at its zero value rather than be computed from the aggregate "frames"
// as if they were per-frame samples (which would silently fabricate a
// percentile/lows/stutter/pacing/cap/regime figure from 5 scene averages).
func TestAggregateTraceSkipsDistributionFigures(t *testing.T) {
	// A large-N steady trace stands in for "aggregate scene values" here -
	// this test is only about Compute's Aggregate branch (does it skip the
	// distribution figures and still populate FPSAvg). FPSAvg is computed as
	// 1000/mean(valid frametimes) for an aggregate trace (not
	// len(Frames)/(DurationMs/1000) via the last-minus-first span), so a
	// 1000-frame steady trace at 16.67ms lands at ~60 either way; the real
	// 5-scene Alien: Isolation fixture (TestAlienIsolationRealFixtureMetrics
	// below) is where the two formulas would actually diverge.
	tr := steady(1000, 16.67)
	tr.Aggregate = true

	m := Compute(tr)

	if !m.Aggregate {
		t.Error("Aggregate = false, want true")
	}
	if m.FrameCount != 1000 {
		t.Errorf("FrameCount = %d, want 1000", m.FrameCount)
	}
	if !closeTo(m.FPSAvg, 60, 0.5) {
		t.Errorf("FPSAvg = %v, want ~60 (throughput is still meaningful for an aggregate trace)", m.FPSAvg)
	}

	if m.FPS1PercentLow != 0 {
		t.Errorf("FPS1PercentLow = %v, want 0 (no per-frame data to derive a percentile from)", m.FPS1PercentLow)
	}
	if m.FPS01PercentLow != 0 {
		t.Errorf("FPS01PercentLow = %v, want 0", m.FPS01PercentLow)
	}
	if m.FrametimeP50 != 0 || m.FrametimeP95 != 0 || m.FrametimeP99 != 0 {
		t.Errorf("FrametimeP50/95/99 = %v/%v/%v, want 0/0/0", m.FrametimeP50, m.FrametimeP95, m.FrametimeP99)
	}
	if m.StutterPct != 0 || m.LongestBadStreak != 0 || m.PacingMs != 0 {
		t.Errorf("StutterPct/LongestBadStreak/PacingMs = %v/%v/%v, want 0/0/0", m.StutterPct, m.LongestBadStreak, m.PacingMs)
	}
	// FrameCapHz IS set for aggregate traces when all scenes sit on one frame time (detectAggregateCap)
	if m.FrameCapHz == nil || math.Abs(*m.FrameCapHz-60) > 0.1 {
		t.Errorf("FrameCapHz = %v, want ~60 (steady 16.67ms aggregate is capped)", m.FrameCapHz)
	}
	if m.FrameCapFraction != 1 {
		t.Errorf("FrameCapFraction = %v, want 1 (all scenes at the same frametime)", m.FrameCapFraction)
	}
	if m.MultiRegime || m.RegimeCount != 0 || m.RegimeModes != nil {
		t.Errorf("MultiRegime/RegimeCount/RegimeModes = %v/%d/%v, want false/0/nil", m.MultiRegime, m.RegimeCount, m.RegimeModes)
	}
}

// TestNonAggregateTraceUnchanged is the negative complement of
// TestAggregateTraceSkipsDistributionFigures: a normal, non-aggregate trace
// (Trace.Aggregate defaults false, as every existing MangoHud/Cyberpunk
// fixture parses to) must still get the full distribution computed exactly as
// before this field was introduced.
func TestNonAggregateTraceUnchanged(t *testing.T) {
	tr := steady(1000, 16.6667)
	if tr.Aggregate {
		t.Fatal("test setup: steady() trace unexpectedly Aggregate")
	}
	m := Compute(tr)
	if m.Aggregate {
		t.Error("Aggregate = true, want false for a plain per-frame trace")
	}
	if !closeTo(m.FPS1PercentLow, 60, 0.1) {
		t.Errorf("FPS1PercentLow = %v, want ~60 - distribution figures must still compute for a non-aggregate trace", m.FPS1PercentLow)
	}
	if !closeTo(m.FrametimeP50, 16.6667, 0.001) {
		t.Errorf("FrametimeP50 = %v, want ~16.6667", m.FrametimeP50)
	}
}

// alienIsolationRealFixture is the real Alien: Isolation benchmark CSV
// (internal/capture/alienisolation.go's adapter, internal/capture/alienisolation_test.go's
// parser-level tests). Lives under internal/capture/testdata, not the
// top-level testdata/ the MangoHud fixtures above use.
const alienIsolationRealFixture = "../capture/testdata/alien-isolation/benchmark-2560x1440-vsync-capped.csv"

// TestAlienIsolationRealFixtureMetrics runs Compute over the real fixture and
// pins the aggregate-result contract end to end: FPSAvg is meaningful (this
// is a 60fps vsync-capped benchmark), Aggregate is true, and FPS1PercentLow -
// a percentile that would require per-frame data this format does not have -
// stays at its honest zero value rather than being fabricated from 5 scene
// averages.
//
// FPSAvg IS pinned to ~60 (within 0.5): for an aggregate trace, Compute uses
// 1000/mean(valid frametimes), not len(Frames)/(DurationMs/1000) via
// Trace.DurationMs()'s last-minus-first span. That span formula is fine for
// a per-frame trace with thousands of points (the documented ~0.03% skew on
// Cyberpunk's 3711-frame fixture), but at N=5 aggregate "frames" it drops a
// whole scene's worth of the run - one point out of five - and inflates
// throughput to ~75fps, a fabricated number that disagrees with this exact
// fixture's own CSV Summary row (Average FPS = 60.00) and each scene's own
// Average Frame Time (16.67ms -> 1000/16.67 = 60.0). The mean-of-frametimes
// formula cross-checks against that Summary row instead of contradicting it.
func TestAlienIsolationRealFixtureMetrics(t *testing.T) {
	f, err := os.Open(alienIsolationRealFixture)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	tr, err := capture.NewAlienIsolation().Parse(f)
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	m := Compute(tr)

	if !m.Aggregate {
		t.Error("Aggregate = false, want true")
	}
	if m.FrameCount != 5 {
		t.Errorf("FrameCount = %d, want 5", m.FrameCount)
	}
	if m.FPS1PercentLow != 0 {
		t.Errorf("FPS1PercentLow = %v, want 0 - no per-frame data in this format to derive a percentile from", m.FPS1PercentLow)
	}
	// Cross-checks the fixture's own CSV Summary row (Average FPS = 60.00)
	// and each scene's Average Frame Time (16.67ms -> 1000/16.67 = 60.0) -
	// see the doc comment above for why the old last-minus-first formula
	// landed at ~75 instead.
	if !closeTo(m.FPSAvg, 60.0, 0.5) {
		t.Errorf("FPSAvg = %v, want ~60.0 (matches the fixture's own Summary Average FPS)", m.FPSAvg)
	}
	// The real fixture is 60Hz-capped (all 5 scenes at 16.67ms average) - verify
	// the real data path (parser → Compute → detectAggregateCap) correctly detects it.
	if m.FrameCapHz == nil {
		t.Error("FrameCapHz = nil, want non-nil for this 60Hz-capped aggregate fixture")
	} else if math.Abs(*m.FrameCapHz-59.99) > 0.05 {
		t.Errorf("FrameCapHz = %v, want ~59.99 (within 0.05)", *m.FrameCapHz)
	}
	if m.FrameCapFraction != 1 {
		t.Errorf("FrameCapFraction = %v, want 1 (all 5 scenes at the cap)", m.FrameCapFraction)
	}
	t.Logf("real fixture: frames=%d duration_ms=%.4f fps_avg=%.4f frame_cap_hz=%v fraction=%.1f (60fps-capped scenes; cross-checked against the CSV's own Summary row)",
		len(tr.Frames), m.DurationMs, m.FPSAvg, m.FrameCapHz, m.FrameCapFraction)
}

// TestSourceTimedemoMetrics runs Compute over a parsed Source-engine timedemo
// result and pins the same aggregate-result contract as
// TestAlienIsolationRealFixtureMetrics: FPSAvg round-trips to the fps the
// sample line reported, and FPS1PercentLow/FPS01PercentLow - percentiles that
// would require per-frame data this format does not have - stay at their
// honest zero value rather than being fabricated from a single average.
func TestSourceTimedemoMetrics(t *testing.T) {
	const line = "2400 frames 40.000 seconds 60.00 fps ( 16.67 ms/f) 5.234 fps variability\n"

	tr, err := capture.NewSourceTimedemo().Parse(strings.NewReader(line))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	m := Compute(tr)

	if !m.Aggregate {
		t.Error("Aggregate = false, want true")
	}
	if m.FrameCount != 1 {
		t.Errorf("FrameCount = %d, want 1", m.FrameCount)
	}
	if m.FPS1PercentLow != 0 {
		t.Errorf("FPS1PercentLow = %v, want 0 - no per-frame data in this format to derive a percentile from", m.FPS1PercentLow)
	}
	if m.FPS01PercentLow != 0 {
		t.Errorf("FPS01PercentLow = %v, want 0", m.FPS01PercentLow)
	}
	// FPSAvg round-trips to the parsed fps (60.00): for a single-frame
	// aggregate trace, Compute's aggregate branch is 1000*1/DurationMs where
	// DurationMs is that one frame's own FrametimeMs (1000/60.00) - so this
	// is algebraically 60.00 again, not a fabricated figure.
	if !closeTo(m.FPSAvg, 60.0, 0.01) {
		t.Errorf("FPSAvg = %v, want 60.0 (the sample line's own fps)", m.FPSAvg)
	}
}

// TestRealFixtures computes metrics over the real, committed MangoHud
// captures (the findings log: SteamOS/Navi33, vkcube, ~144fps, 8631 and 8639
// rows, 7 and 1 corrupt rows respectively) and asserts the figures are sane
// for that run. Exact values aren't pinned - they are whatever the capture
// contains - but they must land in a plausible range for a smooth ~144fps
// run, which is only true if corrupt frames are excluded.
func TestRealFixtures(t *testing.T) {
	for _, name := range []string{
		"../../testdata/mangohud/steamos-navi33-vkcube-1.csv",
		"../../testdata/mangohud/steamos-navi33-vkcube-2.csv",
	} {
		t.Run(name, func(t *testing.T) {
			f, err := os.Open(name)
			if err != nil {
				t.Fatalf("open %s: %v", name, err)
			}
			defer f.Close()

			tr, err := capture.NewMangoHud().Parse(f)
			if err != nil {
				t.Fatalf("parse %s: %v", name, err)
			}
			if !tr.HasCorruption() {
				t.Fatalf("fixture %s: expected at least one corrupt row per the findings log, got none", name)
			}

			m := Compute(tr)

			if m.FPSAvg < 140 || m.FPSAvg > 150 {
				t.Errorf("FPSAvg = %v, want roughly 140-150 for a ~144fps vkcube run", m.FPSAvg)
			}
			if m.FPS1PercentLow < 50 {
				t.Errorf("FPS1PercentLow = %v, want well above zero", m.FPS1PercentLow)
			}
			if m.FPS01PercentLow < 20 {
				t.Errorf("FPS01PercentLow = %v, want well above zero", m.FPS01PercentLow)
			}
			if m.StutterPct < 0 || m.StutterPct > 20 {
				t.Errorf("StutterPct = %v, want a low, sane percentage for a steady vkcube run", m.StutterPct)
			}
			if m.CorruptFrames == 0 {
				t.Errorf("CorruptFrames = 0, want > 0 (the findings log documents corrupt rows in this fixture)")
			}
			if m.FrameCount != len(tr.Frames)-tr.CorruptFrames {
				t.Errorf("FrameCount = %d, want %d (len(Frames)-CorruptFrames)", m.FrameCount, len(tr.Frames)-tr.CorruptFrames)
			}
		})
	}
}

// TestComputeFlagsACappedAggregateRun tests that Compute calls
// detectAggregateCap for aggregate traces and correctly flags a 60Hz-capped
// aggregate run (per-scene averages all at 16.67ms).
func TestComputeFlagsACappedAggregateRun(t *testing.T) {
	tr := capture.Trace{Source: "alien-isolation", Aggregate: true}
	var cum float64
	for i := 0; i < 5; i++ {
		cum += 16.67
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: cum, FrametimeMs: 16.67})
	}
	m := Compute(tr)
	if m.FrameCapHz == nil || math.Abs(*m.FrameCapHz-59.99) > 0.05 || m.FrameCapFraction != 1 {
		t.Fatalf("aggregate run at 16.67 ms per scene not flagged: %+v", m)
	}
}
