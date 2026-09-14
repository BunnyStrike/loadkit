package metrics

import (
	"fmt"
	"math"
	"sort"
)

// This file implements multi-regime detection (plan A3,
// docs/superpowers/plans/2026-07-22-rigbench-p1.md): recognising a capture
// whose frametimes are not one coherent workload but a MIX of several - the
// human-marked-route problem. A route is supposed to bound one thing, but a
// route can accidentally include a menu, a loading screen, and a cutscene
// alongside the actual gameplay it meant to measure, and fps_avg is then the
// mean of unrelated regimes: a true statement about the capture and a false
// one about the hardware.
//
// Proven on real data (FINDINGS.md): the desktop-mode Control capture
// (testdata/mangohud-game/steamos-navi33-control-dx12-1.csv) mixes a sub-5ms
// menu/loading tail, an actual-gameplay body, and a ~33.3ms cutscene cap.
// Its fps_avg of 74.48 describes none of the three.
//
// THE SIGNAL: a multi-modal frametime distribution - frames cluster into
// two or more separated, non-trivial groups rather than one. This is
// deliberately NOT "does the trace contain a menu" or "does it contain a
// cutscene" - there is no hardcoded list of what a regime looks like, only a
// direct read of whether the distribution's mass splits into well-separated
// bands. The method:
//
//  1. Histogram the frametimes. The bin width reuses framecap.go's own
//     proven rule (capBinRelative, capBinFloorMs) - sized relative to the
//     trace's OWN median so a 30fps trace and a 240fps trace each get
//     proportionally sensible resolution. That rule is already tested and
//     tuned for exactly this kind of data; there is no reason to invent a
//     second one for the same file.
//  2. A bin only counts as real density (regimeNoiseFrac, floored at
//     regimeNoiseFloorAbs frames) if it holds enough frames that it cannot
//     plausibly be a single stray or transition frame landing in an
//     otherwise-empty band - real captures are never PERFECTLY empty
//     between regimes (a menu-to-gameplay transition frame, an occasional
//     mid-route hitch), so "populated" has to mean "meaningfully dense",
//     not merely "nonzero".
//  3. Runs of consecutive populated bins are candidate modes. A candidate
//     only becomes a reported regime if it holds regimeMinShare or more of
//     the trace's frames - the plan's own "say >=5%" figure. This is what
//     keeps three stray frames from tripping the detector: three frames is
//     nowhere near 5% of any trace big enough to bother scoring.
//
// DISTINGUISHING THIS FROM A FRAME CAP (framecap.go): a capped run is also
// clustered, but it is UNIMODAL around the cap interval - every frame wants
// to land at (or just above) the same value. Multi-regime is MULTI-modal:
// separated bands at genuinely different frametimes, because they are
// different workloads. A run can be both at once (the desktop Control
// capture arguably is - gameplay plus a capped cutscene), and the two
// detectors run independently and do not suppress each other.
//
// THE ONE EXCEPTION - vsync harmonics of an ALREADY-DETECTED cap. A hard
// compositor cap does not just pin frames at its interval; a frame that
// misses one vsync window presents at exactly 2x the interval, missing two
// windows presents at 3x, and so on - the same regime, doubled or tripled,
// not a second workload. This is real and visible in the fixtures: the
// game-mode Control capture (steamos-navi33-control-dx12-gamemode-1.csv) is
// capped at ~60Hz (framecap.go) and ALSO has a real, non-trivial cluster at
// ~33.3ms - which is exactly 2x its own 16.67ms cap interval, not a second
// workload. Naively counting it as a separate regime would call this run
// multi-regime, which is wrong: it is one capped regime with some doubled
// presentation, the case framecap.go already has a name for. So a candidate
// mode within regimeHarmonicTolerance of a small-integer multiple of the
// trace's OWN detected FrameCapHz interval is attributed to that cap and
// excluded from the regime count. This only ever removes a mode when a cap
// was actually detected on THIS trace - an uncapped trace (the desktop
// capture) gets no such exclusion, which is exactly why the two Control
// captures classify differently even though both have a secondary cluster
// near 33ms.
const (
	// regimeMinFrames mirrors capMinFrames's reasoning in framecap.go: below
	// this population, a "meaningful share" claim is not trustworthy - a
	// handful of frames can trivially look like 100% of one mode by chance.
	regimeMinFrames = 30

	// regimeNoiseFrac / regimeNoiseFloorAbs define "populated" for a
	// histogram bin: at least this fraction of the trace, floored at an
	// absolute frame count so tiny traces don't get a floor of zero or one
	// (which would treat literally every nonzero bin as real density).
	// 0.05% is deliberately far below regimeMinShare (5%) - it only needs to
	// separate "isolated transition/stray frame" from "density", not decide
	// what counts as a regime; that job belongs to regimeMinShare below.
	regimeNoiseFrac     = 0.0005
	regimeNoiseFloorAbs = 2

	// regimeMinShare is the plan's own figure: a cluster must hold at least
	// this share of the trace's valid frames to be reported as a regime.
	// Large enough that three stray frames on a multi-thousand-frame
	// capture (the plan's explicit false-positive case) come nowhere close;
	// small enough to catch a real secondary workload like the cutscene
	// cluster in the fixtures (hundreds of frames, several percent).
	regimeMinShare = 0.05

	// regimeHarmonicTolerance is the relative slack allowed when matching a
	// candidate mode's centre against k * (the trace's own detected cap
	// interval), k=2..regimeHarmonicMaxK. 5% comfortably covers real vsync
	// jitter around an exact doubled/tripled interval (the fixture's actual
	// ratio is ~2.0002) while staying far tighter than the gap between
	// distinct workloads, which in the fixtures differ by tens of percent
	// or more.
	regimeHarmonicTolerance = 0.05
	// regimeHarmonicMaxK bounds how many missed vsync windows in a row are
	// attributed to the same capped regime rather than treated as a new,
	// slower workload. Beyond a few consecutive misses, "this is a
	// different, slower regime" is the more honest reading than "this is
	// still the same cap, just badly missed".
	regimeHarmonicMaxK = 4
)

// RegimeMode is one reported cluster in a multi-regime capture: its centre
// frametime and the share of valid frames it holds, so a human can see what
// the detector found rather than trusting a bare boolean.
type RegimeMode struct {
	CenterMs float64 `json:"center_ms"`
	SharePct float64 `json:"share_pct"`
}

// detectMultiRegime looks for 2+ well-separated, non-trivial modes in
// sorted (ascending, ValidFrames-only frametimes in ms; medianMs is their
// p50, already computed by the caller). capHz is the SAME trace's detected
// frame cap (framecap.go's detectFrameCap result, nil if uncapped) - used
// only to exclude vsync-harmonic clusters of that cap from being counted as
// a separate regime; it never suppresses multi-regime detection outright,
// and an uncapped trace gets no exclusion at all.
//
// Returns the modes that cleared regimeMinShare (after harmonic exclusion),
// in ascending centre order. multi is true iff 2 or more survive.
func detectMultiRegime(sorted []float64, medianMs float64, capHz *float64) (multi bool, modes []RegimeMode) {
	n := len(sorted)
	if n < regimeMinFrames || medianMs <= 0 {
		return false, nil
	}

	binWidth := medianMs * capBinRelative // reuse framecap.go's proven per-median bin rule
	if binWidth < capBinFloorMs {
		binWidth = capBinFloorMs
	}

	noiseFloor := int(math.Ceil(regimeNoiseFrac * float64(n)))
	if noiseFloor < regimeNoiseFloorAbs {
		noiseFloor = regimeNoiseFloorAbs
	}

	counts := map[int64]int{}
	sums := map[int64]float64{}
	for _, v := range sorted {
		b := int64(math.Floor(v / binWidth))
		counts[b]++
		sums[b] += v
	}

	var populated []int64
	for b, c := range counts {
		if c >= noiseFloor {
			populated = append(populated, b)
		}
	}
	sort.Slice(populated, func(i, j int) bool { return populated[i] < populated[j] })

	var capIntervalMs float64
	if capHz != nil && *capHz > 0 {
		capIntervalMs = 1000 / *capHz
	}

	// Walk the populated bins in order, folding consecutive bin indices
	// into one running segment (a candidate mode) and starting a new one
	// wherever the run breaks - a break means at least one bin in between
	// fell below the noise floor, i.e. a genuine thin spot in the
	// distribution.
	var segSum float64
	var segCount int
	var prevBin int64
	haveSeg := false

	flush := func() {
		if !haveSeg {
			return
		}
		if float64(segCount) >= regimeMinShare*float64(n) {
			center := segSum / float64(segCount)
			if capIntervalMs <= 0 || !isCapHarmonic(center, capIntervalMs) {
				modes = append(modes, RegimeMode{
					CenterMs: center,
					SharePct: float64(segCount) / float64(n) * 100,
				})
			}
		}
		haveSeg = false
		segSum, segCount = 0, 0
	}

	for _, b := range populated {
		if haveSeg && b == prevBin+1 {
			segSum += sums[b]
			segCount += counts[b]
		} else {
			flush()
			segSum, segCount = sums[b], counts[b]
			haveSeg = true
		}
		prevBin = b
	}
	flush()

	return len(modes) >= 2, modes
}

// isCapHarmonic reports whether center sits within regimeHarmonicTolerance
// of a small-integer multiple (k=2..regimeHarmonicMaxK) of capIntervalMs -
// the vsync-doubling/tripling signature described in this file's doc
// comment. k=1 (the cap's own cluster) is deliberately never checked here;
// that cluster is the reference point, not something to exclude.
func isCapHarmonic(center, capIntervalMs float64) bool {
	for k := 2; k <= regimeHarmonicMaxK; k++ {
		mult := float64(k) * capIntervalMs
		if math.Abs(center-mult)/mult <= regimeHarmonicTolerance {
			return true
		}
	}
	return false
}

// MultiRegimeWarning returns an operator-facing line when this run was
// detected as mixing distinct performance regimes, and ok=false otherwise
// (plan A3, "surface it in run and import output... as a WARNING, not an
// error"). Mirrors FrameCapWarning's shape (framecap.go) so `rigbench run`
// and `rigbench import` print both with the same pattern.
func (m Metrics) MultiRegimeWarning() (line string, ok bool) {
	if !m.MultiRegime {
		return "", false
	}
	return fmt.Sprintf(
		"this capture mixes %d distinct performance regimes (e.g. menu + gameplay + a capped cutscene); "+
			"fps_avg averages them and is not a clean hardware number - re-capture a tighter window",
		m.RegimeCount,
	), true
}
