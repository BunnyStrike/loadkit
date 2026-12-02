package metrics

// This file implements paired-present detection: recognising a capture in
// which the game issues MORE THAN ONE present per displayed frame, so the
// frame COUNT is inflated while the wall-clock stays correct.
//
// Why this matters, and why it is worse than a frame cap: a capped run is
// still an honest measurement of a capped configuration - it is merely not
// comparable to an uncapped one, which is what FrameCapWarning says. A
// paired-present run is different. FPSAvg is 1000/mean(frametime) over every
// present, so when half the presents are phantoms a few hundred microseconds
// after a real frame, the mean frametime halves and FPSAvg reports roughly
// TWICE the displayed rate. That is not a less-comparable number, it is a
// wrong one.
//
// It was found on The Witcher 3 (2026-08-26, the findings log). Measured on real
// captures of the same scene: 14.4% fast-fraction on the DX12/VKD3D build and
// 49.1% on DX11/DXVK, both at 100% alternation, against a true displayed rate
// of ~31 and ~34 fps while FPSAvg would have reported ~60 and ~42. Crucially
// NO existing corruption rule fires on it: isCorruptFrametime compares a
// frame's frametime against its own elapsed-column delta, and a phantom
// present is internally consistent - it really was presented 0.6ms after the
// last one. The data is not corrupt; it is describing something other than
// displayed frames.
//
// WHY NOT AN ABSOLUTE MILLISECOND CUTOFF: "faster than 5ms is a phantom"
// would condemn every frame of the vkcube fixture, which genuinely runs a
// trivial scene at a rock-steady ~144fps (6.94ms), and would misread any
// title that legitimately renders fast. Like framecap.go, detection here
// looks only at the SHAPE of the distribution, relative to the trace's own
// median.
//
// THE SIGNATURE, and why BOTH halves are required:
//
//  1. a meaningful share of frames are implausibly fast RELATIVE TO THE
//     TRACE'S OWN MEDIAN (below pairedFastRatio x median). Ordinary scene
//     variance does not produce many of these: the real control-endgame
//     captures sit at 0.2% and 2.1%, and vkcube at 0.2%.
//  2. those fast frames ALTERNATE with normal ones - each is immediately
//     preceded by a frame that is NOT fast. This is what separates a
//     double-present (phantom always follows a real frame, so alternation is
//     ~100%) from a capture that simply spans two regimes, e.g. a fast menu
//     section followed by slow gameplay. That shape has a large fast
//     fraction but the fast frames are CONTIGUOUS, so alternation collapses
//     and nothing is flagged - which matters, because discarding it would
//     throw away a legitimate result.
//
// WHY THE REFERENCE IS p75 AND NOT THE MEDIAN: in a perfectly paired trace
// half the presents ARE phantoms, so the median sits ON the phantom value -
// a median-relative cutoff then collapses to nothing and the detector reports
// a clean trace. That is not hypothetical: the real W3 DX11 capture measured
// 49.1% fast, one percentage point from flipping the median onto the fast
// mode and silently disabling detection on the very shape it exists to catch.
// A high percentile stays inside the real-frame cluster for any phantom share
// up to ~75%, so the reference is computed here rather than accepted from a
// caller who might reasonably pass the median.
//
// Thresholds were chosen against the real traces rather than invented. At
// pairedFastRatio = 0.5 the separation is wide in both dimensions:
//
//	trace                    fast%   alternation
//	witcher3 DX11            49.1%   100.0%   <- flagged
//	witcher3 DX12            14.4%   100.0%   <- flagged
//	control-endgame desktop   2.1%    84.7%
//	control-endgame p1        0.2%    93.3%
//	vkcube                    0.2%    57.9%
//	cyberpunk2077 (x2)        0.0%       -
//
// The nearest non-W3 trace is 2.1% against a 5% gate (and independently fails
// the alternation gate at 84.7% against 90%), while the nearest W3 trace is
// 14.4% - so both gates hold with margin on both sides.
const (
	// pairedFastRatio: a frame below this multiple of the trace's median is
	// "implausibly fast" for that trace. Relative, never absolute.
	pairedFastRatio = 0.5
	// pairedFractionThreshold: the share of such frames needed before the
	// shape is considered structural rather than scene variance.
	pairedFractionThreshold = 0.05
	// pairedAlternationThreshold: how reliably a fast frame must follow a
	// non-fast one. A true double-present is ~100%.
	pairedAlternationThreshold = 0.90
	// pairedMinFrames: below this there is no distribution to reason about.
	pairedMinFrames = 20
	// pairedReferencePercentile locates a NORMAL frame. See the note above on
	// why this is not the median.
	pairedReferencePercentile = 75
)

// detectPairedPresents reports the share of implausibly-fast frames, how
// strongly they alternate with normal frames, and whether both gates are met.
//
// ordered MUST be in capture order - alternation is a statement about
// neighbours, so a sorted slice would silently destroy the signal and report
// alternation ~0 for a perfectly paired trace.
func detectPairedPresents(ordered []float64) (fraction, alternation float64, paired bool) {
	if len(ordered) < pairedMinFrames {
		return 0, 0, false
	}
	reference := percentile(sortedCopy(ordered), pairedReferencePercentile)
	if reference <= 0 {
		return 0, 0, false
	}
	cutoff := reference * pairedFastRatio

	fast := make([]bool, len(ordered))
	fastCount := 0
	for i, v := range ordered {
		if v < cutoff {
			fast[i] = true
			fastCount++
		}
	}
	if fastCount == 0 {
		return 0, 0, false
	}
	fraction = float64(fastCount) / float64(len(ordered))

	// Alternation is measured only over fast frames that HAVE a predecessor;
	// frame 0 is skipped because "did a normal frame precede it" is not a
	// question that exists for it.
	considered, followingNormal := 0, 0
	for i := 1; i < len(ordered); i++ {
		if !fast[i] {
			continue
		}
		considered++
		if !fast[i-1] {
			followingNormal++
		}
	}
	if considered > 0 {
		alternation = float64(followingNormal) / float64(considered)
	}

	paired = fraction > pairedFractionThreshold && alternation > pairedAlternationThreshold
	return fraction, alternation, paired
}
