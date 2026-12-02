// Package metrics derives per-run figures from a capture trace. Every function
// here is pure: the same bundle always yields the same numbers, which is what
// lets the score model change later without re-benchmarking anything.
package metrics

import "github.com/bunnystrike/rigbench/internal/capture"

// stutterWindow is the trailing frame count used for the running median.
const stutterWindow = 100

// stutterFactor: a frame is a stutter when it exceeds this multiple of the
// running median frametime (spec §B1).
const stutterFactor = 2.0

// Metrics are the per-run figures. Field names are schema field names.
type Metrics struct {
	// FrameCount is the VALID frame count (corrupt frames excluded) - the
	// same population every other field on this struct besides FPSAvg and
	// DurationMs is derived from. It deliberately does NOT match the
	// population behind FPSAvg (see that field's doc) - do not compute
	// throughput yourself as FrameCount/DurationMs, use FPSAvg. The total
	// frame count FPSAvg actually uses is always recoverable as
	// FrameCount+CorruptFrames.
	FrameCount    int     `json:"frame_count"`
	CorruptFrames int     `json:"corrupt_frames"`
	DurationMs    float64 `json:"duration_ms"`

	FPSAvg          float64 `json:"fps_avg"`
	FPS1PercentLow  float64 `json:"fps_1pct_low"`
	FPS01PercentLow float64 `json:"fps_0p1pct_low"`

	FrametimeP50 float64 `json:"frametime_p50_ms"`
	FrametimeP95 float64 `json:"frametime_p95_ms"`
	FrametimeP99 float64 `json:"frametime_p99_ms"`

	StutterPct       float64 `json:"stutter_pct"`
	LongestBadStreak int     `json:"longest_bad_streak"`
	PacingMs         float64 `json:"pacing_ms"`

	// FrameCapHz is nil unless detectFrameCap (framecap.go) found a hard
	// floor in the frametime distribution - a compositor/engine cap, not a
	// hardware ceiling (spec plan A2). A POINTER specifically: "not capped"
	// must never be representable the same way as "capped at 0Hz", which a
	// bare float64 zero value would do. See framecap.go's file-level doc
	// comment for the detection method and why it is not a hardcoded list of
	// refresh rates.
	FrameCapHz *float64 `json:"frame_cap_hz,omitempty"`
	// FrameCapFraction is the share of valid frames sitting in the detected
	// cap's cluster - the evidence a human uses to judge the call at a
	// glance. Always 0 when FrameCapHz is nil.
	FrameCapFraction float64 `json:"frame_cap_fraction,omitempty"`

	// PairedPresents is true when the capture contains more than one present
	// per displayed frame (pairedpresent.go). Unlike FrameCapHz - which marks
	// a run that is honest but not comparable - this marks FPSAvg as WRONG:
	// the phantom presents halve the mean frametime, so FPSAvg reports about
	// twice the displayed rate. A trace with this set must not be published.
	PairedPresents bool `json:"paired_presents,omitempty"`
	// PairedPresentFraction is the share of valid frames that are
	// implausibly fast relative to the trace's own p75. Always 0 when
	// PairedPresents is false.
	PairedPresentFraction float64 `json:"paired_present_fraction,omitempty"`
	// PairedPresentAlternation is how reliably those fast frames follow a
	// normal one (~1.0 for a true double-present). Always 0 when
	// PairedPresents is false.
	PairedPresentAlternation float64 `json:"paired_present_alternation,omitempty"`

	// MultiRegime is true when detectMultiRegime (regime.go, spec plan A3)
	// found 2+ well-separated, non-trivial modes in the frametime
	// distribution - the signature of a route that mixes distinct
	// workloads (menu + gameplay + a cutscene, say) rather than measuring
	// one thing. Unlike FrameCapHz, this is NOT itself grounds to exclude
	// fps_avg from anything automatically: the raw log is still evidence
	// and the fix is a tighter route next time, not discarding this run -
	// see MultiRegimeWarning (regime.go) and score.Aggregate, which flags
	// but does not invalidate a multi-regime pass.
	MultiRegime bool `json:"multi_regime"`
	// RegimeCount is len(RegimeModes) - surfaced as its own field so a
	// consumer can check "how many" without decoding the modes array.
	// 0 or 1 whenever MultiRegime is false.
	RegimeCount int `json:"regime_count"`
	// RegimeModes is the evidence behind MultiRegime: each surviving
	// cluster's centre frametime and share of valid frames, in ascending
	// centre order, so a human can see what the detector found. Nil
	// (omitted) whenever RegimeCount is 0.
	RegimeModes []RegimeMode `json:"regime_modes,omitempty"`

	// Aggregate mirrors capture.Trace.Aggregate: true when the source only
	// gave per-scene/per-run AGGREGATE values (e.g. Alien: Isolation's
	// benchmark CSV), not per-frame samples. When true, the DISTRIBUTION
	// figures above - FPS1PercentLow, FPS01PercentLow, FrametimeP50/95/99,
	// StutterPct, LongestBadStreak, PacingMs, MultiRegime/RegimeCount/RegimeModes
	// - are NOT populated and stay at their zero values: there is no per-frame data
	// to derive them from, and fabricating one would violate this project's
	// no-fake-numbers rule. FrameCapHz/FrameCapFraction ARE set for an aggregate
	// trace when every scene sits on one frame time (detectAggregateCap).
	// Only FrameCount, DurationMs, and FPSAvg are meaningful for an aggregate
	// trace - and both of those are derived DIFFERENTLY than for a non-aggregate
	// trace: DurationMs is the sum of the per-scene average frametimes (this
	// format gives no real wall-clock), not tr.DurationMs()'s last-minus-first
	// span, and FPSAvg is 1000/mean(those same frametimes) rather than
	// len(Frames)/(DurationMs/1000) - see the Compute doc comment.
	Aggregate bool `json:"aggregate"`

	// Zones is present only for zoned workloads (superbench): per-zone figures,
	// transitions excluded. See zones.go.
	Zones []Zone `json:"zones,omitempty"`
}

// Compute derives Metrics from a trace.
//
// Every DISTRIBUTION figure below - the percentiles, both lows, stutter and
// pacing - is derived from tr.ValidFrames(), never tr.Frames. tr.Frames
// includes rows capture flagged Corrupt - MangoHud's confirmed bug of
// writing its ~11.3-hour absolute clock into the frametime column instead of
// a per-frame delta (the findings log, capture/trace.go). Iterating tr.Frames
// directly would let those rows dominate the slowest-percentile metrics
// below: fps_0p1pct_low is the mean of the slowest 0.1% of frames, which on
// the real 8631-frame fixture is exactly 8 rows, 7 of which are corrupt -
// reading Frames would report ~0.00003 fps on a trace that is in fact a
// smooth ~144 fps capture. CorruptFrames is surfaced on Metrics precisely so
// this exclusion is never silent to a consumer.
//
// FPSAvg is the one exception: it is THROUGHPUT, not a distribution figure,
// so it counts every frame in tr.Frames, corrupt included - see the
// assignment below for why.
//
// FPS1PercentLow is 1000 / mean(slowest 1% of frametimes) - spec §B1. The
// industry uses three incompatible definitions; this is ours and it is written
// into the schema.
func Compute(tr capture.Trace) Metrics {
	valid := tr.ValidFrames()
	m := Metrics{
		FrameCount:    len(valid),
		CorruptFrames: tr.CorruptFrames,
	}
	if m.FrameCount == 0 {
		return m
	}

	// An AGGREGATE trace (tr.Aggregate - capture/trace.go) branches here,
	// ahead of the non-aggregate DurationMs/FPSAvg formulas below, because
	// those formulas are wrong for it. tr.DurationMs() is last.TimeMs minus
	// first.TimeMs, which structurally spans only N-1 of N points - for a
	// per-frame trace with thousands of frames that's negligible (~0.03% on
	// Cyberpunk's 3711-frame fixture, per the doc below), but an aggregate
	// "frame" is a whole scene average, so N is tiny (5 for Alien: Isolation)
	// and the dropped point is ~20% of the run, not noise: it turns a true
	// 60fps benchmark into a fabricated ~75fps. Each aggregate frame is a
	// full, independent measurement - none of them is "between two points"
	// the way a per-frame sample is - so every one of them belongs in both
	// the numerator and the denominator, which is exactly mean(frametimes),
	// not a span that only ever counted N-1 gaps.
	//
	// DurationMs here is therefore the SUM of the valid frametimes, not
	// tr.DurationMs()'s span - this format gives no real wall-clock to sum
	// towards (Frame.TimeMs is a synthetic running total the adapter built,
	// not a logged elapsed column; see capture/alienisolation.go). It exists
	// so FPSAvg stays self-consistent with the documented
	// len/(DurationMs/1000) shape used elsewhere, not as a wall-clock claim.
	// FPSAvg = 1000/mean(valid frametimes), which is algebraically the same
	// division once DurationMs is that sum.
	if tr.Aggregate {
		m.Aggregate = true
		var sum float64
		for _, f := range valid {
			sum += f.FrametimeMs
		}
		m.DurationMs = sum
		if m.DurationMs > 0 {
			m.FPSAvg = 1000 * float64(m.FrameCount) / m.DurationMs
		}
		fts := make([]float64, 0, len(valid))
		for _, f := range valid {
			fts = append(fts, f.FrametimeMs)
		}
		m.FrameCapHz, m.FrameCapFraction = detectAggregateCap(fts)
		return m
	}

	// DurationMs uses the trace's own elapsed span (tr.DurationMs, built from
	// Frame.TimeMs - the "elapsed" column, which the corruption never
	// touches; see capture/trace.go) rather than summing valid frametimes.
	// Summing only the valid frames' FrametimeMs would come up short by
	// however much wall-clock time the excluded corrupt frames actually
	// occupied (each one was a real, if mis-logged, frame) - a small but
	// avoidable inaccuracy given the trustworthy span is sitting right there
	// on the trace.
	m.DurationMs = tr.DurationMs()

	// FPSAvg counts every frame in tr.Frames, not just tr.ValidFrames() -
	// unlike every other figure in this function. A corrupt frame was still
	// a real, presented frame: MangoHud's bug only clobbers that row's
	// FrametimeMs cell, and DurationMs above is built from TimeMs (the
	// elapsed column), which the corruption never touches. So the same
	// population (all presented frames) is on both sides of this division.
	// Using m.FrameCount (the valid-only count) here instead would
	// systematically understate throughput on any capture with corrupt
	// frames, while their wall-clock time still counts in DurationMs. The
	// corrupt frames' FrametimeMs values themselves never enter this or any
	// other calculation - only the count of them does.
	if m.DurationMs > 0 {
		m.FPSAvg = float64(len(tr.Frames)) / (m.DurationMs / 1000)
	}

	ft := make([]float64, 0, len(valid))
	for _, f := range valid {
		ft = append(ft, f.FrametimeMs)
	}

	sorted := sortedCopy(ft)
	m.FrametimeP50 = percentile(sorted, 50)
	m.FrametimeP95 = percentile(sorted, 95)
	m.FrametimeP99 = percentile(sorted, 99)

	// Frame-cap detection (framecap.go) runs over the same ValidFrames-only,
	// already-sorted population as every other distribution figure above -
	// corrupt frames must not skew this any more than they skew a
	// percentile. m.FrametimeP50 is reused as the median rather than
	// recomputed, since it is already exactly that.
	m.FrameCapHz, m.FrameCapFraction = detectFrameCap(sorted, m.FrametimeP50)

	// Paired-present detection (pairedpresent.go) deliberately takes `ft`,
	// the frametimes in CAPTURE ORDER, not `sorted`. Its second gate asks
	// whether each implausibly-fast frame follows a normal one, which is a
	// statement about neighbours - handing it the sorted slice would destroy
	// that signal and silently report every paired trace as clean.
	if frac, alt, paired := detectPairedPresents(ft); paired {
		m.PairedPresents = true
		m.PairedPresentFraction = frac
		m.PairedPresentAlternation = alt
	}

	// Multi-regime detection (regime.go, spec plan A3) runs over the same
	// population and reuses m.FrameCapHz - not to gate whether it runs, but
	// so a candidate mode that is really just vsync-doubling of an
	// already-detected cap doesn't get counted as a second workload. See
	// regime.go's file-level doc comment.
	m.MultiRegime, m.RegimeModes = detectMultiRegime(sorted, m.FrametimeP50, m.FrameCapHz)
	m.RegimeCount = len(m.RegimeModes)

	if v := meanSlowest(sorted, 0.01); v > 0 {
		m.FPS1PercentLow = 1000 / v
	}
	if v := meanSlowest(sorted, 0.001); v > 0 {
		m.FPS01PercentLow = 1000 / v
	}

	m.StutterPct, m.LongestBadStreak = stutter(ft)
	m.PacingMs = pacing(ft)
	return m
}

// stutter counts frames exceeding stutterFactor x the running median of the
// preceding stutterWindow frames, and the longest consecutive run of them.
func stutter(ft []float64) (pct float64, longest int) {
	bad, streak := 0, 0
	for i := range ft {
		lo := i - stutterWindow
		if lo < 0 {
			lo = 0
		}
		if i == 0 {
			continue
		}
		med := median(ft[lo:i])
		if med > 0 && ft[i] > med*stutterFactor {
			bad++
			streak++
			if streak > longest {
				longest = streak
			}
		} else {
			streak = 0
		}
	}
	if len(ft) > 0 {
		pct = float64(bad) / float64(len(ft)) * 100
	}
	return pct, longest
}

// pacing is the mean absolute frame-to-frame change in frametime. Lower is smoother.
func pacing(ft []float64) float64 {
	if len(ft) < 2 {
		return 0
	}
	sum := 0.0
	for i := 1; i < len(ft); i++ {
		d := ft[i] - ft[i-1]
		if d < 0 {
			d = -d
		}
		sum += d
	}
	return sum / float64(len(ft)-1)
}
