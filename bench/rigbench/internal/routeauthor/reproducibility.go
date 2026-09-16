package routeauthor

import "fmt"

// DefaultUnprovenThreshold is the checkpoint threshold emitted when
// reproducibility was not proven (no re-runs, or the route failed to re-reach
// its scene). Conservative; the human tunes it at the review gate.
const DefaultUnprovenThreshold = 0.05

// minCalibratedThreshold floors a calibrated threshold so a zero-diff run
// (identical re-renders) still yields a usable, non-zero comparison bound.
const minCalibratedThreshold = 0.01

// RerunResult is one distilled-route replay's checkpoint outcome.
type RerunResult struct {
	Present bool
	Diff    float64
}

// Calibrate decides reproducibility and the checkpoint threshold from re-runs.
func Calibrate(results []RerunResult, margin float64) (threshold float64, proven bool, reason string) {
	if len(results) == 0 {
		return DefaultUnprovenThreshold, false, "no re-runs performed"
	}
	maxDiff := 0.0
	absent := 0
	for _, r := range results {
		if !r.Present {
			absent++
			continue
		}
		if r.Diff > maxDiff {
			maxDiff = r.Diff
		}
	}
	if absent > 0 {
		return DefaultUnprovenThreshold, false, fmt.Sprintf("route did not re-reach its scene on %d/%d re-runs", absent, len(results))
	}
	th := maxDiff * margin
	if th < minCalibratedThreshold {
		th = minCalibratedThreshold
	}
	return th, true, fmt.Sprintf("checkpoint present on all %d re-runs, worst diff %.4f", len(results), maxDiff)
}
