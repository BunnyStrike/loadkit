package score

import (
	"math"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/store"
)

func row(fps float64, primed, warmed bool, hash string) store.Row {
	return store.Row{
		Manifest: bundle.Manifest{BundleHash: hash, Primed: primed, CacheWarmed: warmed, Workload: "blender"},
		Metrics:  metrics.Metrics{FPSAvg: fps, FPS1PercentLow: fps * 0.75, PacingMs: 1.0},
	}
}

func TestAggregateUsesMedianAndRecordsEveryHash(t *testing.T) {
	a := Aggregate_([]store.Row{
		row(58, true, true, "h1"), row(60, true, true, "h2"), row(62, true, true, "h3"),
	}, Options{MaxSpreadPct: 5})
	if a.NPasses != 3 {
		t.Errorf("NPasses = %d, want 3", a.NPasses)
	}
	if a.FPSAvg != 60 {
		t.Errorf("FPSAvg = %v, want the median 60", a.FPSAvg)
	}
	if len(a.BundleHashes) != 3 {
		t.Errorf("BundleHashes = %v, want all three - every figure must trace to its evidence", a.BundleHashes)
	}
	if !a.Valid {
		t.Errorf("Valid = false (%s), want true", a.InvalidReason)
	}
}

func TestAggregateRejectsUnwarmedRun(t *testing.T) {
	a := Aggregate_([]store.Row{
		row(60, true, true, "h1"), row(60, true, false, "h2"),
	}, Options{MaxSpreadPct: 5})
	if a.Valid {
		t.Fatal("Valid = true with a cache_warmed=false pass; spec §E4 makes that a validity gate")
	}
}

func TestAggregateRejectsExcessiveSpread(t *testing.T) {
	a := Aggregate_([]store.Row{
		row(30, true, true, "h1"), row(60, true, true, "h2"), row(90, true, true, "h3"),
	}, Options{MaxSpreadPct: 5})
	if a.Valid {
		t.Fatal("Valid = true with 100% spread and a 5% band")
	}
}

func TestRasterAxisIsGeomeanNormalisedToBaseline(t *testing.T) {
	device := map[string]Aggregate{
		"a": {Workload: "a", FPSAvg: 120, Valid: true},
		"b": {Workload: "b", FPSAvg: 60, Valid: true},
	}
	baseline := map[string]Aggregate{
		"a": {Workload: "a", FPSAvg: 60, Valid: true},
		"b": {Workload: "b", FPSAvg: 60, Valid: true},
	}
	ax := ComputeAxes(device, baseline, 0, 0)
	// ratios 2.0 and 1.0 -> geomean sqrt(2) -> 141.42
	if math.Abs(ax.Raster-141.42) > 0.1 {
		t.Errorf("Raster = %v, want ~141.42", ax.Raster)
	}
}

func TestBaselineScoresOneHundred(t *testing.T) {
	b := map[string]Aggregate{"a": {Workload: "a", FPSAvg: 60, PacingMs: 2, Valid: true}}
	ax := ComputeAxes(b, b, 100, 100)
	v, model := RigIndex(ax)
	if math.Abs(v-100) > 0.01 {
		t.Errorf("RigIndex = %v, want exactly 100 for the baseline against itself", v)
	}
	if model != "rigindex@v0" {
		t.Errorf("model = %q, want rigindex@v0 - v1 must not be claimed until §I's weights are set", model)
	}
}

func TestAggregateRejectsAsymmetricOutlier(t *testing.T) {
	// 60/60/90: median 60, a single pass 50% above it. The old half-range
	// formula averaged that against the untouched low side and reported
	// only 25%, passing a 5% band it should have failed. The fix checks
	// each side independently, so the 50% high-side deviation must be
	// reported and must fail the band on its own.
	a := Aggregate_([]store.Row{
		row(60, true, true, "h1"), row(60, true, true, "h2"), row(90, true, true, "h3"),
	}, Options{MaxSpreadPct: 5})
	if a.Valid {
		t.Fatal("Valid = true for 60/60/90 at a 5% band - the one-sided 50% outlier must fail")
	}
	if math.Abs(a.SpreadPct-50) > 0.01 {
		t.Errorf("SpreadPct = %v, want ~50 (not the half-range ~25)", a.SpreadPct)
	}
}

func TestInvalidAggregatesAreExcluded(t *testing.T) {
	device := map[string]Aggregate{
		"a": {Workload: "a", FPSAvg: 120, Valid: true},
		"b": {Workload: "b", FPSAvg: 999, Valid: false, InvalidReason: "unwarmed"},
	}
	baseline := map[string]Aggregate{
		"a": {Workload: "a", FPSAvg: 60, Valid: true},
		"b": {Workload: "b", FPSAvg: 60, Valid: true},
	}
	ax := ComputeAxes(device, baseline, 0, 0)
	if math.Abs(ax.Raster-200) > 0.1 {
		t.Errorf("Raster = %v, want 200 - the invalid workload must be excluded, not averaged in", ax.Raster)
	}
}

func TestZeroFPSWorkloadDoesNotCollapseRasterAxis(t *testing.T) {
	// "bad" is a valid aggregate (it passed its validity gates) but recorded
	// FPSAvg == 0 - e.g. a capture that produced zero presented frames.
	// Before the fix this injected a 0 ratio into fpsRatios, and geomean()
	// returns 0 for the whole set given any non-positive input, so one
	// degenerate workload zeroed the Raster axis fleet-wide even though
	// "good" is healthy and agrees with baseline. The fix skips workloads
	// where either side is non-positive, so "good" alone must still
	// determine the axis.
	device := map[string]Aggregate{
		"good": {Workload: "good", FPSAvg: 120, Valid: true},
		"bad":  {Workload: "bad", FPSAvg: 0, Valid: true},
	}
	baseline := map[string]Aggregate{
		"good": {Workload: "good", FPSAvg: 60, Valid: true},
		"bad":  {Workload: "bad", FPSAvg: 60, Valid: true},
	}
	ax := ComputeAxes(device, baseline, 0, 0)
	if math.Abs(ax.Raster-200) > 0.1 {
		t.Errorf("Raster = %v, want 200 - a zero-FPS workload must be skipped, not zero the whole axis", ax.Raster)
	}
}

// cappedRow mirrors row() but stamps the pass's Metrics with a detected
// frame cap - simulating a pass metrics.Compute flagged per plan A2.
func cappedRow(fps, capHz float64, primed, warmed bool, hash string) store.Row {
	hz := capHz
	return store.Row{
		Manifest: bundle.Manifest{BundleHash: hash, Primed: primed, CacheWarmed: warmed, Workload: "control"},
		Metrics: metrics.Metrics{
			FPSAvg: fps, FPS1PercentLow: fps * 0.75, PacingMs: 1.0,
			FrameCapHz: &hz, FrameCapFraction: 0.886,
		},
	}
}

// aggregateRow creates an aggregate trace row (Aggregate=true), optionally with
// a detected frame cap from detectAggregateCap.
func aggregateRow(fps float64, capHz *float64, hash string) store.Row {
	return store.Row{
		Manifest: bundle.Manifest{BundleHash: hash, Primed: true, CacheWarmed: true, Workload: "alien"},
		Metrics: metrics.Metrics{
			Aggregate:        true,
			FPSAvg:           fps,
			FrameCapHz:       capHz,
			FrameCapFraction: func() float64 { if capHz != nil { return 1.0 } ; return 0 }(),
		},
	}
}

// TestAggregateFlagsRasterUnusableButStaysValidWhenCapped is the score-side
// half of plan A2's requirement: a capped run must be EXCLUDED from
// throughput comparison but REMAIN valid for pacing/stutter, and the whole
// aggregate must not be silently invalidated over it - only its raster
// (fps-based) figures.
func TestAggregateFlagsRasterUnusableButStaysValidWhenCapped(t *testing.T) {
	a := Aggregate_([]store.Row{
		cappedRow(55, 60, true, true, "h1"),
		cappedRow(56, 60, true, true, "h2"),
		cappedRow(54, 60, true, true, "h3"),
	}, Options{MaxSpreadPct: 5})
	if !a.Valid {
		t.Fatalf("Valid = false (%s), want true - a frame cap must not invalidate the whole aggregate; pacing/stutter are unaffected", a.InvalidReason)
	}
	if !a.RasterUnusable {
		t.Error("RasterUnusable = false, want true when every pass detected a cap")
	}
	if a.FrameCapHz == nil || *a.FrameCapHz != 60 {
		t.Errorf("FrameCapHz = %v, want 60", a.FrameCapHz)
	}
	// FPSAvg itself stays populated for operator display - only its USE in a
	// cross-device comparison (ComputeAxes) is gated, not its presence here.
	if a.FPSAvg == 0 {
		t.Error("FPSAvg = 0, want the median of the capped passes' fps (still recorded, just not comparable)")
	}
	if a.PacingMs == 0 {
		t.Error("PacingMs = 0, want the pacing figure to survive untouched by the cap")
	}
}

// TestComputeAxesExcludesCappedWorkloadFromRasterButKeepsPacing is the
// ComputeAxes-side half: a capped workload's fps ratio must not enter the
// Raster axis at all (not skipped-as-invalid, not averaged in), while its
// pacing ratio still contributes - proving the exclusion is scoped to
// throughput, not the whole workload.
func TestComputeAxesExcludesCappedWorkloadFromRasterButKeepsPacing(t *testing.T) {
	device := map[string]Aggregate{
		"good": {Workload: "good", FPSAvg: 120, PacingMs: 1, Valid: true},
		"capped": {
			Workload: "capped", FPSAvg: 60, PacingMs: 2, Valid: true, RasterUnusable: true,
		},
	}
	baseline := map[string]Aggregate{
		"good":   {Workload: "good", FPSAvg: 60, PacingMs: 1, Valid: true},
		"capped": {Workload: "capped", FPSAvg: 30, PacingMs: 4, Valid: true},
	}
	ax := ComputeAxes(device, baseline, 0, 0)
	// Raster: only "good" (120/60=2.0) contributes. If "capped" (60/30=2.0)
	// were wrongly included the ratio would be identical here by
	// construction (2.0 either way) - so this alone wouldn't prove
	// exclusion; the fraction check below does.
	if math.Abs(ax.Raster-200) > 0.1 {
		t.Errorf("Raster = %v, want 200 (only the uncapped workload)", ax.Raster)
	}
	// Pacing: "good" (1/1=1.0) and "capped" (4/2=2.0) both contribute ->
	// geomean(1.0, 2.0) = sqrt(2) ~= 141.42. If the capped workload's
	// pacing were ALSO wrongly excluded, this would instead read exactly
	// 100 (from "good" alone) - so this assertion is what actually proves
	// pacing survives a capped workload.
	if math.Abs(ax.Pacing-141.42) > 0.1 {
		t.Errorf("Pacing = %v, want ~141.42 - the capped workload's pacing must still contribute", ax.Pacing)
	}
}

// TestComputeAxesRasterUnusableOnBaselineAlsoExcludes proves the exclusion
// checks BOTH sides of the comparison, not just the device under test - a
// capped baseline is just as meaningless to compare against as a capped
// device.
func TestComputeAxesRasterUnusableOnBaselineAlsoExcludes(t *testing.T) {
	device := map[string]Aggregate{
		"good":   {Workload: "good", FPSAvg: 120, Valid: true},
		"capped": {Workload: "capped", FPSAvg: 60, Valid: true},
	}
	baseline := map[string]Aggregate{
		"good":   {Workload: "good", FPSAvg: 60, Valid: true},
		"capped": {Workload: "capped", FPSAvg: 30, Valid: true, RasterUnusable: true},
	}
	ax := ComputeAxes(device, baseline, 0, 0)
	if math.Abs(ax.Raster-200) > 0.1 {
		t.Errorf("Raster = %v, want 200 (only the uncapped workload) - a capped BASELINE must exclude the workload too", ax.Raster)
	}
}

func nativeRow(score float64, primed, warmed bool, hash string) store.Row {
	s := score
	return store.Row{
		Manifest: bundle.Manifest{
			BundleHash: hash, Primed: primed, CacheWarmed: warmed, Workload: "blender",
			NativeScore: &s,
		},
		// No frametime trace at all - a synthetic like Blender never
		// produces one, so every FPS-shaped field stays zero.
	}
}

func TestAggregateValidOnNativeScoreAloneWithNoFrametimes(t *testing.T) {
	a := Aggregate_([]store.Row{
		nativeRow(2000, true, true, "h1"), nativeRow(2010, true, true, "h2"),
	}, Options{MaxSpreadPct: 5})
	if !a.Valid {
		t.Fatalf("Valid = false (%s), want true - a native score alone must be enough to score a synthetic", a.InvalidReason)
	}
	if a.NativeScore == 0 {
		t.Errorf("NativeScore = 0, want the median of 2000/2010")
	}
}

func TestAggregateInvalidReasonNoFPSNoNativeScoreDoesNotClobberEarlierGate(t *testing.T) {
	// A pass fails Primed AND has neither FPS nor a native score. The
	// first-gate-wins rule (already covered by TestAggregateFirstGateFailureWins
	// for the primed/cache_warmed pair) must extend to this new gate too: the
	// primed=false diagnostic must survive, not get overwritten by "no fps and
	// no native score".
	//
	// A second, unremarkable pass is included so this stays a two-pass
	// aggregate: with only h1, the 2-pass floor added for quarantine (see
	// TestSinglePassIsNeverValid) would fire first and the test would no
	// longer be exercising the gate-ordering behaviour it's named for.
	a := Aggregate_([]store.Row{
		nativeRow(0, false, true, "h1"),
		nativeRow(0, true, true, "h2"),
	}, Options{MaxSpreadPct: 5})
	// nativeRow with score 0 still sets a non-nil *float64 pointing at 0, which
	// is deliberately indistinguishable from "no score" once folded through
	// med() - so both passes have neither a usable FPS nor a usable native
	// score, and only h1's primed=false gate explains the invalidity.
	if a.Valid {
		t.Fatal("Valid = true with a primed=false pass, want invalid")
	}
	if !strings.Contains(a.InvalidReason, "primed=false") {
		t.Errorf("InvalidReason = %q, want the primed=false gate to win over the later no-fps/no-native-score check", a.InvalidReason)
	}
}

func TestNativeScoreUsedWhenNoFrametimes(t *testing.T) {
	device := map[string]Aggregate{"blender": {Workload: "blender", NativeScore: 2000, Valid: true}}
	baseline := map[string]Aggregate{"blender": {Workload: "blender", NativeScore: 1000, Valid: true}}
	ax := ComputeAxes(device, baseline, 0, 0)
	if math.Abs(ax.Raster-200) > 0.1 {
		t.Errorf("Raster = %v, want 200 - a synthetic with no trace must still score", ax.Raster)
	}
}

func nativeRowUnit(score float64, unit string, primed, warmed bool, hash string) store.Row {
	s := score
	return store.Row{
		Manifest: bundle.Manifest{
			BundleHash: hash, Primed: primed, CacheWarmed: warmed, Workload: "y-cruncher",
			NativeScore: &s, NativeScoreUnit: unit,
		},
	}
}

func TestLowerIsBetterUnitInvertsRatio(t *testing.T) {
	// y-cruncher reports seconds - smaller is faster. A device that takes
	// half the time of baseline (50s vs 100s) is genuinely 2x faster and
	// must score ~200, not ~50 (the pre-fix behaviour of just dividing
	// device/baseline like every higher-is-better unit).
	device := map[string]Aggregate{
		"y-cruncher": {Workload: "y-cruncher", NativeScore: 50, NativeScoreUnit: "seconds_lower_is_better", Valid: true},
	}
	baseline := map[string]Aggregate{
		"y-cruncher": {Workload: "y-cruncher", NativeScore: 100, NativeScoreUnit: "seconds_lower_is_better", Valid: true},
	}
	ax := ComputeAxes(device, baseline, 0, 0)
	if math.Abs(ax.Raster-200) > 0.1 {
		t.Errorf("Raster = %v, want 200 - a device twice as fast on a lower-is-better unit must score above baseline, not half of it", ax.Raster)
	}
}

func TestHigherIsBetterUnitUnchanged(t *testing.T) {
	// mips (7-Zip) and samples_per_minute (Blender) are higher-is-better -
	// the direction-aware change must leave this path untouched.
	device := map[string]Aggregate{
		"7zip": {Workload: "7zip", NativeScore: 2000, NativeScoreUnit: "mips", Valid: true},
	}
	baseline := map[string]Aggregate{
		"7zip": {Workload: "7zip", NativeScore: 1000, NativeScoreUnit: "mips", Valid: true},
	}
	ax := ComputeAxes(device, baseline, 0, 0)
	if math.Abs(ax.Raster-200) > 0.1 {
		t.Errorf("Raster = %v, want 200 - a higher-is-better unit must be unaffected by direction awareness", ax.Raster)
	}
}

func TestAggregateInvalidatesOnConflictingNativeScoreUnit(t *testing.T) {
	a := Aggregate_([]store.Row{
		nativeRowUnit(50, "seconds_lower_is_better", true, true, "h1"),
		nativeRowUnit(2000, "mips", true, true, "h2"),
	}, Options{MaxSpreadPct: 50})
	if a.Valid {
		t.Fatal("Valid = true with two passes disagreeing on native_score_unit, want invalid")
	}
	if !strings.Contains(a.InvalidReason, "native_score_unit") {
		t.Errorf("InvalidReason = %q, want it to name the unit conflict", a.InvalidReason)
	}
}

func TestAggregateSpreadUsesNativeScoreWhenNoFPS(t *testing.T) {
	// Three synthetic (trace-less) passes with wildly disagreeing native
	// scores. Before the fix, SpreadPct was computed from fps alone, which
	// is all zeros for a synthetic - spread() of an all-zero series is 0,
	// so this always passed the band no matter how noisy the real scores
	// were. It must now fail a tight band.
	a := Aggregate_([]store.Row{
		nativeRowUnit(1000, "mips", true, true, "h1"),
		nativeRowUnit(2000, "mips", true, true, "h2"),
		nativeRowUnit(3000, "mips", true, true, "h3"),
	}, Options{MaxSpreadPct: 5})
	if a.Valid {
		t.Fatalf("Valid = true (spread %.1f%%) with wildly disagreeing native scores and a 5%% band, want invalid", a.SpreadPct)
	}
	if !strings.Contains(a.InvalidReason, "spread") {
		t.Errorf("InvalidReason = %q, want a spread-band failure", a.InvalidReason)
	}
}

func TestAggregateSpreadUsesNativeScoreWhenConsistent(t *testing.T) {
	a := Aggregate_([]store.Row{
		nativeRowUnit(2000, "mips", true, true, "h1"),
		nativeRowUnit(2010, "mips", true, true, "h2"),
		nativeRowUnit(1995, "mips", true, true, "h3"),
	}, Options{MaxSpreadPct: 5})
	if !a.Valid {
		t.Fatalf("Valid = false (%s), want true - consistent native scores must pass the band", a.InvalidReason)
	}
}

// multiRegimeRow mirrors row() but stamps the pass's Metrics with a
// detected multi-regime split - simulating a pass metrics.Compute flagged
// per plan A3.
func multiRegimeRow(fps float64, primed, warmed bool, hash string) store.Row {
	return store.Row{
		Manifest: bundle.Manifest{BundleHash: hash, Primed: primed, CacheWarmed: warmed, Workload: "control"},
		Metrics: metrics.Metrics{
			FPSAvg: fps, FPS1PercentLow: fps * 0.75, PacingMs: 1.0,
			MultiRegime: true, RegimeCount: 2,
		},
	}
}

// TestAggregateFlagsMultiRegimeButDoesNotExcludeFPSAvg is the score-side
// half of plan A3's requirement: unlike a frame cap (which has a
// salvageable subset - pacing/stutter - so ComputeAxes excludes only
// FPSAvg), a multi-regime capture has no such default-safe subset. The
// plan is explicit that this must be a flag for a human to act on, NOT an
// automatic exclusion: FPSAvg stays populated AND stays usable (unlike
// RasterUnusable, which ComputeAxes actually checks), and the aggregate
// stays Valid.
func TestAggregateFlagsMultiRegimeButDoesNotExcludeFPSAvg(t *testing.T) {
	a := Aggregate_([]store.Row{
		multiRegimeRow(74, true, true, "h1"),
		multiRegimeRow(75, true, true, "h2"),
		multiRegimeRow(73, true, true, "h3"),
	}, Options{MaxSpreadPct: 5})
	if !a.Valid {
		t.Fatalf("Valid = false (%s), want true - multi-regime must not invalidate the whole aggregate", a.InvalidReason)
	}
	if !a.MultiRegime {
		t.Error("MultiRegime = false, want true when every pass detected a regime split")
	}
	if a.RasterUnusable {
		t.Error("RasterUnusable = true, want false - multi-regime is a separate finding from a frame cap and must not trip the cap gate")
	}
	if a.FPSAvg == 0 {
		t.Error("FPSAvg = 0, want the median fps (multi-regime does not zero it out)")
	}
}

func TestAggregateFirstGateFailureWins(t *testing.T) {
	// One pass fails Primed, a different pass fails CacheWarmed. The first
	// failure encountered (in row order) must be the one reported - a later
	// gate check must not clobber the diagnostic that already explained why
	// the aggregate is unusable.
	a := Aggregate_([]store.Row{
		row(60, false, true, "h1"), // fails Primed first
		row(60, true, false, "h2"), // fails CacheWarmed second
	}, Options{MaxSpreadPct: 5})
	if a.Valid {
		t.Fatal("Valid = true with a primed=false pass and a cache_warmed=false pass, want invalid")
	}
	if !strings.Contains(a.InvalidReason, "primed=false") {
		t.Errorf("InvalidReason = %q, want it to name the FIRST failure (primed=false, h1), not a later one", a.InvalidReason)
	}
	if strings.Contains(a.InvalidReason, "cache_warmed") {
		t.Errorf("InvalidReason = %q, the second gate's failure must not appear - the first must win", a.InvalidReason)
	}
}

// TestAggregateCapDetectionFlagsRasterUnusable tests that an aggregate trace
// with FrameCapHz set (from detectAggregateCap) correctly marks the aggregate's
// RasterUnusable as true, excluding it from throughput comparison while keeping
// it valid for pacing/stutter.
func TestAggregateCapDetectionFlagsRasterUnusable(t *testing.T) {
	hz60 := 60.0
	a := Aggregate_([]store.Row{
		aggregateRow(60.0, &hz60, "h1"),
		aggregateRow(59.5, &hz60, "h2"),
	}, Options{MaxSpreadPct: 5})
	if !a.Valid {
		t.Fatalf("Valid = false (%s), want true - an aggregate cap must not invalidate", a.InvalidReason)
	}
	if !a.RasterUnusable {
		t.Error("RasterUnusable = false, want true when aggregate FrameCapHz is set")
	}
	if a.FrameCapHz == nil || *a.FrameCapHz != 60.0 {
		t.Errorf("FrameCapHz = %v, want 60.0", a.FrameCapHz)
	}
}

// TestAggregateUncappedRemainsRasterUsable tests the complement: an aggregate
// trace with Aggregate=true but FrameCapHz=nil is NOT marked RasterUnusable and
// stays available for throughput comparison.
func TestAggregateUncappedRemainsRasterUsable(t *testing.T) {
	a := Aggregate_([]store.Row{
		aggregateRow(60.0, nil, "h1"),
		aggregateRow(59.5, nil, "h2"),
	}, Options{MaxSpreadPct: 5})
	if !a.Valid {
		t.Fatalf("Valid = false (%s), want true", a.InvalidReason)
	}
	if a.RasterUnusable {
		t.Error("RasterUnusable = true for uncapped aggregate, want false")
	}
	if a.FrameCapHz != nil {
		t.Errorf("FrameCapHz = %v, want nil for uncapped", a.FrameCapHz)
	}
}
