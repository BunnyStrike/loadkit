package score

import (
	"math"
	"strings"
)

// LowerIsBetter reports whether a smaller value is the better result for the
// given native score unit (e.g. y-cruncher's "seconds_lower_is_better" -
// less time is faster). Direction is derived from the unit's own name rather
// than a hardcoded list of workload ids, so a future lower-is-better unit is
// handled by naming convention alone: suffix it with "lower_is_better" and
// it inverts automatically. Everything else (mips, samples_per_minute, an
// empty unit, ...) is treated as higher-is-better, which is the default for
// nearly every benchmark score.
func LowerIsBetter(unit string) bool {
	return strings.HasSuffix(unit, "lower_is_better")
}

// Axes are the measured dimensions, each normalised so the baseline device
// scores 100. P0 computes three; thermal/soak and storage arrive in P1 with
// sustained-load plans and fio (spec §G).
type Axes struct {
	Raster     float64 `json:"raster"`
	Pacing     float64 `json:"pacing"`
	Efficiency float64 `json:"efficiency"`
}

// ComputeAxes normalises a device's aggregates against the baseline device's.
// Only workloads valid on BOTH sides contribute - an invalid aggregate is
// excluded, never averaged in.
//
// wattsAvg/baselineWatts are system power for the efficiency axis; pass 0 for
// both when no power source was available, which yields Efficiency = 0.
func ComputeAxes(device, baseline map[string]Aggregate, wattsAvg, baselineWatts float64) Axes {
	var fpsRatios, pacingRatios []float64

	for name, d := range device {
		b, ok := baseline[name]
		if !ok || !d.Valid || !b.Valid {
			continue
		}
		// Both sides of every ratio must be strictly positive. A zero (or
		// negative) numerator is just as fatal as a zero denominator: one
		// degenerate workload - say a capture that recorded FPSAvg == 0 -
		// would otherwise inject a 0 into fpsRatios, and geomean() treats
		// any non-positive input as "impossible" and returns 0 for the
		// WHOLE set. That zeroes the axis across every other, healthy
		// workload with no diagnostic, indistinguishable from "no
		// overlapping workloads at all". Skipping the bad workload here
		// keeps one degenerate pass from destroying the rest.
		//
		// Synthetics (Blender, y-cruncher, 7-Zip) never produce a frametime
		// trace, so FPSAvg == 0 for them on both sides. Fall back to
		// NativeScore in that case - but only when BOTH sides lack FPS, and
		// only when the fallback value itself is usable on both sides too,
		// so a workload contributes to the ratio using one consistent
		// source on both device and baseline, never FPS on one side and a
		// native score on the other.
		dv, bv := d.FPSAvg, b.FPSAvg
		usingNative := false
		if dv == 0 && bv == 0 {
			dv, bv = d.NativeScore, b.NativeScore
			usingNative = true
		}
		// A capped FPSAvg on either side measures a compositor policy, not
		// hardware (spec plan A2) - skip this workload's throughput ratio
		// entirely rather than comparing a cap against real hardware
		// performance in either direction. Native-score workloads (Blender,
		// y-cruncher, 7-Zip) never produce a frametime trace, so
		// RasterUnusable is never set for them - this guard only ever
		// excludes the FPS path, never the native-score fallback.
		capped := !usingNative && (d.RasterUnusable || b.RasterUnusable)
		if !capped && dv > 0 && bv > 0 {
			ratio := dv / bv
			if usingNative {
				// Direction lives on the unit, not the workload id. A
				// lower-is-better score (y-cruncher's seconds) must invert
				// to baseline/device so that a genuinely faster device
				// scores ABOVE 100, not below it - otherwise a device twice
				// as fast as baseline (device=50s, baseline=100s) would
				// compute 50/100=0.5 -> 50, exactly backwards from the 200
				// a real 2x speedup deserves. Both sides are already gated
				// strictly positive above, so this inversion can't divide
				// by zero.
				unit := d.NativeScoreUnit
				if unit == "" {
					unit = b.NativeScoreUnit
				}
				if LowerIsBetter(unit) {
					ratio = bv / dv
				}
			}
			fpsRatios = append(fpsRatios, ratio)
		}
		// Lower pacing is better, so the ratio is inverted. Same reasoning
		// applies here (already gated both sides).
		if d.PacingMs > 0 && b.PacingMs > 0 {
			pacingRatios = append(pacingRatios, b.PacingMs/d.PacingMs)
		}
	}

	ax := Axes{
		Raster: geomean(fpsRatios) * 100,
		Pacing: geomean(pacingRatios) * 100,
	}
	if wattsAvg > 0 && baselineWatts > 0 && len(fpsRatios) > 0 {
		devicePerf := geomean(fpsRatios)
		ax.Efficiency = (devicePerf / (wattsAvg / baselineWatts)) * 100
	}
	return ax
}

// geomean returns the geometric mean, or 0 for an empty set or a set
// containing any non-positive value (a geometric mean is undefined there -
// log is undefined for zero/negative inputs).
//
// 0 is deliberately overloaded to mean both "no data" and "impossible
// input" here, and that is safe only because of two things holding
// together:
//
//  1. Every caller in this package now pre-filters non-positive values
//     before they ever reach geomean. ComputeAxes only appends to
//     fpsRatios/pacingRatios when both sides of the ratio are strictly
//     positive (see the loop above), so the non-positive branch below is
//     unreachable in normal operation - it exists as a safety net against
//     a future caller that forgets to filter, not as a path this package
//     exercises today.
//  2. 0 is already the package-wide "no data" sentinel for an Axes value:
//     RigIndex's doc comment states "Axes with no data (0) are excluded
//     rather than dragging the score down," and it implements that by
//     testing v > 0. A geomean result of 0 - whether from an empty input
//     or a (should-be-unreachable) non-positive one - flows straight into
//     an Axes field and gets excluded the same way. Returning a separate
//     (value, ok) pair here would just push that same 0-to-"excluded"
//     translation up one call frame without removing the ambiguity, since
//     Axes has no other way to represent "excluded" and every axis must
//     still collapse to 0 for RigIndex to drop it. So the sentinel is kept,
//     but it must never again silently swallow a *reachable* non-positive
//     input the way the pre-fix fpsRatios path did - the filtering in
//     ComputeAxes is what makes that guarantee, not this function.
func geomean(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	sum := 0.0
	for _, x := range v {
		if x <= 0 {
			return 0
		}
		sum += math.Log(x)
	}
	return math.Exp(sum / float64(len(v)))
}
