package metrics

import (
	"fmt"
	"math"
)

// This file implements frame-cap detection (plan A2,
// docs/superpowers/plans/2026-07-22-rigbench-p1.md): recognising a run whose
// frametimes are pinned by a compositor/engine cap (e.g. vsync to a 60Hz
// display) rather than free-running at whatever the hardware can do.
//
// Why this matters: FINDINGS.md's "Game mode vs desktop mode" section shows a
// real Control capture where game mode ran 88.6% of its frames at ~16.67ms
// (a hard 60fps cap) while a desktop-mode capture of the same title ran
// uncapped. Averaging fps_avg across those two runs compares a compositor
// policy, not hardware - exactly the mistake this detector exists to catch
// before a distro-comparison chart repeats it.
//
// WHY NOT A HARDCODED LIST OF REFRESH RATES: a naive match against {60, 75,
// 90, 120, 144, 165, 240, ...} cannot tell a genuine cap from a run that
// happens to sit at a steady fps because that IS the hardware's ceiling for
// that workload - vkcube rendering a trivial scene at a rock-steady ~144fps
// (testdata/mangohud/steamos-navi33-vkcube-*.csv) is exactly that case, and
// 6.94ms (144Hz) is itself a "canonical" interval a list-match would flag.
// The plan's own P1a doc calls this out explicitly. So detection here never
// compares against a fixed interval table; it looks only at the SHAPE of the
// frametime distribution.
//
// THE SIGNATURE THIS LOOKS FOR: a hard floor. Under a cap, presentation
// cannot happen faster than the cap interval - frames pile up at (or just
// above) that interval and almost none land meaningfully faster. Under a
// hardware/workload ceiling with no cap, frames still scatter on BOTH sides
// of their typical value (an easy moment renders faster, a hard moment
// renders slower), even when the average is steady. So a genuine cap needs
// TWO things to both hold, and the tolerance defining "within the cluster"
// is derived from the trace's OWN local jitter, not a fixed millisecond
// constant:
//
//  1. a MAJORITY of frames sit within a tight cluster around one interval
//     (capClusterThreshold) - a cap governs most of the run, not just the
//     easy moments within it. This is what separates the real "desktop
//     mode" Control capture (NOT capped: only 40% of its frames happen to
//     land near its fastest achievable interval, because only the easiest
//     scenes get there - see FINDINGS.md) from the real "game mode" capture
//     (CAPPED: 89.6% pinned to the interval, because the cap governs every
//     frame regardless of scene difficulty).
//  2. very few frames sit meaningfully FASTER than that cluster
//     (capFasterThreshold) - a cap makes the cluster's fast edge a wall.
//     This is what separates vkcube (NOT capped: ~17% of its frames land
//     meaningfully faster than its own densest cluster - real two-sided GPU/
//     driver jitter, no floor) from game-mode Control (CAPPED: ~1.3% faster
//     - a wall, not jitter).
//
// These two thresholds and the tolerance-derivation parameters below were
// tuned against the three real fixtures and checked for stability across a
// wide sweep of the tunable parameters (window width 10-25%, tolerance
// multiplier 1.5-2.5x) - classification never flipped for any of the three
// real captures across that whole sweep. See framecap-report.md for the
// numbers.
const (
	// capMinFrames is the smallest population this detector will even
	// attempt to classify. Below this there isn't enough data for a cluster
	// fraction to mean anything - a 3-frame trace can trivially look "100%
	// clustered" by chance. Chosen well below the real fixtures' sample
	// sizes (thousands of frames) and well above the point where a fraction
	// is statistical noise.
	capMinFrames = 30

	// capBinRelative sizes the histogram bin used to find the candidate
	// cluster (the modal frametime) as a fraction of the trace's OWN median
	// frametime - so a 30fps cap (33ms bins) and a 240fps cap (~4ms bins)
	// each get proportionally sensible resolution, rather than one fixed
	// millisecond width being too coarse for a fast cap or too fine for a
	// slow one. capBinFloorMs stops the bin collapsing to near-zero width on
	// an extremely fast trace.
	capBinRelative = 0.02
	capBinFloorMs  = 0.1

	// capWindowRelative bounds the window (as a fraction of the candidate
	// peak) used to estimate LOCAL jitter around that peak. This is
	// deliberately local, not the whole trace's variance: a multi-regime
	// capture (menu + gameplay + a cutscene cap) has plenty of variance
	// elsewhere that has nothing to do with how tight the candidate cluster
	// itself is.
	capWindowRelative = 0.15

	// capToleranceMultiple converts the local median-absolute-deviation
	// (MAD) into a symmetric tolerance around the peak: tol = k * localMAD.
	// k=2 keeps the tolerance under ~1.35 standard deviations for a
	// roughly-normal local jitter distribution (MAD*1.4826 approximates
	// sigma), which matters for telling a genuine cap apart from ordinary
	// hardware jitter: at k=2 a symmetric (uncapped) distribution still has
	// a comfortable >5% of its mass beyond the tolerance on the fast side
	// (capFasterThreshold below), so ordinary jitter cannot masquerade as a
	// cap merely because its own spread sets a generous tolerance.
	capToleranceMultiple = 2.0

	// capClusterThreshold: a cap must govern a MAJORITY of the run, not just
	// its easiest moments. See point 1 above.
	capClusterThreshold = 0.50

	// capFasterThreshold: a cap's fast edge is a wall - almost nothing gets
	// past it. See point 2 above.
	capFasterThreshold = 0.05
)

// detectFrameCap looks for a hard floor in sorted (ascending, ValidFrames-
// only frametimes in ms; medianMs is their p50, already computed by the
// caller as FrametimeP50). It returns a nil hz when no cap is detected -
// too few frames, no dominant cluster, or a cluster with too many frames
// genuinely faster than it - and otherwise the cap frequency in Hz (rounded
// to 2 decimal places - refresh rates are not always whole numbers, e.g.
// 59.94Hz) plus the fraction of valid frames sitting in that cluster, which
// is the evidence a human uses to judge the call.
func detectFrameCap(sorted []float64, medianMs float64) (hz *float64, fraction float64) {
	n := len(sorted)
	if n < capMinFrames || medianMs <= 0 {
		return nil, 0
	}

	binWidth := medianMs * capBinRelative
	if binWidth < capBinFloorMs {
		binWidth = capBinFloorMs
	}

	peak := modalFrametime(sorted, binWidth)
	if peak <= 0 {
		return nil, 0
	}

	tol := clusterTolerance(sorted, peak, binWidth)

	var clusterCount, fasterCount int
	for _, v := range sorted {
		d := v - peak
		switch {
		case math.Abs(d) <= tol:
			clusterCount++
		case d < -tol:
			fasterCount++
		}
	}

	clusterFraction := float64(clusterCount) / float64(n)
	fasterFraction := float64(fasterCount) / float64(n)

	if clusterFraction < capClusterThreshold || fasterFraction > capFasterThreshold {
		return nil, 0
	}

	h := math.Round((1000/peak)*100) / 100
	return &h, clusterFraction
}

// modalFrametime finds the densest histogram bin (bin width binWidth) and
// returns the mean of the actual frametimes that fall in it - a more
// accurate candidate cap value than the bin's own rounded center.
//
// Tie-breaking (equal-count bins) picks the SMALLEST bin value, applied via
// a strict total order (count descending, then bin value ascending) so the
// result is independent of map iteration order - Go's map iteration order is
// randomised, and this function must return the same peak on every call for
// the same input (metrics.Compute's contract: "the same bundle always
// yields the same numbers").
func modalFrametime(sorted []float64, binWidth float64) float64 {
	counts := map[float64]int{}
	sums := map[float64]float64{}
	for _, v := range sorted {
		b := math.Round(v/binWidth) * binWidth
		counts[b]++
		sums[b] += v
	}

	bestBin, bestCount := 0.0, -1
	for b, c := range counts {
		if c > bestCount || (c == bestCount && b < bestBin) {
			bestCount, bestBin = c, b
		}
	}
	if bestCount <= 0 {
		return 0
	}
	return sums[bestBin] / float64(bestCount)
}

// clusterTolerance estimates how far a frametime may sit from peak and still
// count as "in the cluster", derived from the LOCAL spread around peak
// (capWindowRelative) rather than the whole trace's variance or a fixed
// millisecond constant - see the file-level doc comment for why that
// distinction is what makes this a real detector rather than a list-match.
func clusterTolerance(sorted []float64, peak, binWidth float64) float64 {
	window := peak * capWindowRelative
	var windowed []float64
	for _, v := range sorted {
		if math.Abs(v-peak) <= window {
			windowed = append(windowed, v)
		}
	}
	tol := capToleranceMultiple * mad(windowed, peak)
	if tol < binWidth {
		tol = binWidth
	}
	return tol
}

// FrameCapWarning returns an operator-facing line when this run was detected
// as frame-capped, and ok=false when it was not (plan A2, "surface it in run
// and import output... A capped run must be obvious to the operator at the
// moment of capture, not discovered later"). Centralised here so `rigbench
// run` and `rigbench import` - two different command packages - print the
// identical warning rather than two copies that could drift.
func (m Metrics) FrameCapWarning() (line string, ok bool) {
	if m.FrameCapHz == nil {
		return "", false
	}
	return fmt.Sprintf(
		"frame-capped at %.2f Hz (%.1f%% of frames sit at the cap) - fps_avg measures the cap, "+
			"not the hardware, and must not be compared against an uncapped run; pacing/stutter remain valid",
		*m.FrameCapHz, m.FrameCapFraction*100,
	), true
}

// mad is the median absolute deviation of vals from center - a robust
// (outlier-resistant) spread estimate, used instead of standard deviation so
// a handful of stray hitch frames inside the window can't blow the estimated
// tolerance up.
func mad(vals []float64, center float64) float64 {
	if len(vals) == 0 {
		return 0
	}
	devs := make([]float64, len(vals))
	for i, v := range vals {
		devs[i] = math.Abs(v - center)
	}
	return median(devs)
}

// aggregateCapSpread is how tightly an aggregate run's per-scene averages must agree to call a
// cap: every scene within 0.5% of the scenes' mean.
const aggregateCapSpread = 0.005

// detectAggregateCap recognises a cap in an AGGREGATE trace (per-scene averages, no frames).
// It keeps to this file's rule of never matching a list of refresh rates: the signature is
// agreement ACROSS scenes. Different scenes carry different load (uncapped, Alien: Isolation's
// scenes spread 122-148 fps on the Steam Machine), so every scene landing on the same frame time
// means something other than the scenes set the pace. At least 3 scenes are needed to say so.
func detectAggregateCap(frametimes []float64) (hz *float64, fraction float64) {
	if len(frametimes) < 3 {
		return nil, 0
	}
	var mean float64
	for _, f := range frametimes {
		if f <= 0 {
			return nil, 0
		}
		mean += f
	}
	mean /= float64(len(frametimes))
	for _, f := range frametimes {
		if math.Abs(f-mean)/mean > aggregateCapSpread {
			return nil, 0
		}
	}
	v := 1000 / mean
	return &v, 1
}
