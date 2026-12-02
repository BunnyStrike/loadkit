// Package score turns per-run metrics into comparable axis values and one
// composite index. Every figure carries the bundle hashes it came from.
package score

import (
	"fmt"
	"sort"

	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/store"
)

// Aggregate is one workload's result across N passes on one device+platform.
type Aggregate struct {
	Workload       string  `json:"workload"`
	NPasses        int     `json:"n_passes"`
	FPSAvg         float64 `json:"fps_avg"`
	FPS1PercentLow float64 `json:"fps_1pct_low"`
	PacingMs       float64 `json:"pacing_ms"`
	NativeScore    float64 `json:"native_score,omitempty"`
	// NativeScoreUnit is copied from the passes' manifests (bundle.Manifest.
	// NativeScoreUnit) so ComputeAxes can tell whether this workload's score
	// is higher-is-better or lower-is-better (see LowerIsBetter). Empty when
	// the workload has no native score at all.
	NativeScoreUnit string   `json:"native_score_unit,omitempty"`
	SpreadPct       float64  `json:"spread_pct"`
	BundleHashes    []string `json:"bundle_hashes"`
	// Excluded lists passes that were kept out of this aggregate by
	// quarantine, so the exclusion is visible on the figure itself rather
	// than only in a log line somewhere upstream of it.
	Excluded      []ExcludedPass `json:"excluded,omitempty"`
	Valid         bool           `json:"valid"`
	InvalidReason string         `json:"invalid_reason,omitempty"`

	// RasterUnusable is true when at least one contributing pass detected a
	// frame-rate cap (metrics.Metrics.FrameCapHz != nil - spec plan A2). A
	// capped run's FPSAvg measures the compositor's cap, not the device
	// under test, so ComputeAxes must skip this aggregate's FPSAvg when
	// building the Raster (and therefore Efficiency) axis - see ComputeAxes.
	//
	// This deliberately does NOT set InvalidReason/Valid=false: pacing and
	// stutter are untouched by a cap - the findings log's "Game mode vs desktop
	// mode" found the capped run's consistency figures were arguably
	// BETTER, not corrupted - so invalidating the whole aggregate would
	// throw away good pacing evidence over a throughput problem alone. FPSAvg
	// itself also stays populated (for operator display); only its use in a
	// cross-device throughput COMPARISON is gated by this flag.
	RasterUnusable bool `json:"raster_unusable,omitempty"`
	// FrameCapHz is the detected cap carried up from whichever pass first
	// reported one, for operator visibility. Nil unless RasterUnusable.
	FrameCapHz *float64 `json:"frame_cap_hz,omitempty"`

	// MultiRegime is true when at least one contributing pass detected a
	// multi-regime frametime distribution (metrics.Metrics.MultiRegime -
	// spec plan A3). Deliberately does NOT gate FPSAvg the way
	// RasterUnusable does: a frame cap has a salvageable subset (pacing and
	// stutter stay trustworthy even when throughput doesn't), but a
	// multi-regime capture has no such default-safe subset - the fix is a
	// tighter route next time, not an automatic exclusion this package
	// would have to invent a policy for. So this field exists purely for
	// operator visibility, carried up to where a human reviewing the
	// aggregate will actually see it, and the decision to discard or keep
	// the pass is left to them.
	MultiRegime bool `json:"multi_regime,omitempty"`
}

// Options carries everything Aggregate_ needs beyond the rows themselves.
//
// It is a struct rather than positional parameters for two reasons: two of
// these fields are numbers, and a transposed pair of positional floats is a
// silent wrong answer rather than a compile error; and a future gate can be
// added here without churning every call site.
type Options struct {
	// MaxSpreadPct is the acceptable pass-to-pass variance band.
	MaxSpreadPct float64

	// RequiredPasses is the plan's pass count. 0 means no plan was supplied
	// (push accepts --workloads without one); the 2-pass floor below still
	// applies in that case.
	RequiredPasses int

	// Quarantine excludes bundles by hash. The zero value excludes nothing,
	// so a caller that does not set it behaves exactly as this function did
	// before quarantine existed.
	Quarantine quarantine.Set
}

// minPasses is a floor that cannot be configured away.
//
// spread() returns 0 for fewer than two samples, so a one-pass aggregate
// reports spread_pct: 0 - a flawless consistency figure derived from a single
// measurement. That was verified on real hardware on 2026-08-07, where one
// pass produced `n_passes: 1 | spread_pct: 0 | valid: True`. A consistency
// claim with nothing to be consistent WITH is manufactured, which is the one
// thing this project exists to prevent, so it is an invariant here rather
// than a policy knob a caller could set to 1.
const minPasses = 2

// ExcludedPass records a pass that was kept out of this aggregate, so the
// exclusion is never silent. BundleHashes lists only the passes that actually
// contributed - "no number without a bundle hash" holds exactly - and this
// accounts for the difference between what was indexed and what was used.
type ExcludedPass struct {
	BundleHash string `json:"bundle_hash"`
	Reason     string `json:"reason"`
	Source     string `json:"source"` // local | upstream
}

// Aggregate_ folds passes into one figure. opts.MaxSpreadPct is the
// acceptable pass-to-pass variance band; exceeding it invalidates the
// aggregate rather than quietly averaging noise (spec §C1.2).
func Aggregate_(rows []store.Row, opts Options) Aggregate {
	var a Aggregate

	// Filtering happens HERE rather than at the call sites. There are three
	// of them (profile.Build twice, push once), and a fourth added later
	// could forget - putting it in the one function that turns rows into a
	// figure makes forgetting impossible.
	kept := make([]store.Row, 0, len(rows))
	for _, r := range rows {
		if e, ok := opts.Quarantine.Excluded(r.Manifest.BundleHash); ok {
			a.Excluded = append(a.Excluded, ExcludedPass{
				BundleHash: r.Manifest.BundleHash,
				Reason:     e.Reason,
				Source:     e.Source,
			})
			continue
		}
		kept = append(kept, r)
	}
	rows = kept
	a.NPasses = len(rows)
	// Initialized (not left nil) so a fully-excluded aggregate still marshals
	// bundle_hashes as [] rather than null - the JSON schema requires an
	// array (see profile.schema.json), and Go's zero-value nil slice
	// marshals to null, which would fail validation for the exact
	// "everything was quarantined" case this whole mechanism exists to
	// represent honestly rather than error out of.
	a.BundleHashes = []string{}

	// The pass-count gates run BEFORE the per-pass loop so a structural
	// shortfall ("you are missing passes") is reported ahead of a per-pass
	// gate failure - it is the more actionable diagnostic when both hold.
	// Inside the loop the existing first-reason-wins convention is unchanged.
	if n := len(a.Excluded); len(rows) == 0 {
		if n > 0 {
			a.InvalidReason = fmt.Sprintf("no passes (all %d excluded by quarantine)", n)
		} else {
			a.InvalidReason = "no passes"
		}
		return a
	}
	a.Workload = rows[0].Manifest.Workload
	if len(rows) < minPasses {
		a.InvalidReason = fmt.Sprintf("%d of %d minimum passes%s: spread is undefined below %d passes",
			len(rows), minPasses, quarantineNote(len(a.Excluded)), minPasses)
	} else if opts.RequiredPasses > 0 && len(rows) < opts.RequiredPasses {
		a.InvalidReason = fmt.Sprintf("%d of %d required passes%s",
			len(rows), opts.RequiredPasses, quarantineNote(len(a.Excluded)))
	}

	var fps, lows, pacing, native []float64
	var unit string
	unitConflict := false
	for _, r := range rows {
		a.BundleHashes = append(a.BundleHashes, r.Manifest.BundleHash)
		// Only the first gate failure is recorded - once InvalidReason is set,
		// later passes must not silently overwrite the diagnostic that first
		// explained why the aggregate is unusable.
		if a.InvalidReason == "" && !r.Manifest.Primed {
			a.InvalidReason = fmt.Sprintf("pass with primed=false (%s)", r.Manifest.BundleHash)
		}
		if a.InvalidReason == "" && !r.Manifest.CacheWarmed {
			a.InvalidReason = fmt.Sprintf("pass with cache_warmed=false (%s)", r.Manifest.BundleHash)
		}
		fps = append(fps, r.Metrics.FPSAvg)
		lows = append(lows, r.Metrics.FPS1PercentLow)
		pacing = append(pacing, r.Metrics.PacingMs)
		if r.Metrics.FrameCapHz != nil {
			a.RasterUnusable = true
			if a.FrameCapHz == nil {
				a.FrameCapHz = r.Metrics.FrameCapHz
			}
		}
		if r.Metrics.MultiRegime {
			a.MultiRegime = true
		}
		if r.Manifest.NativeScore != nil {
			native = append(native, *r.Manifest.NativeScore)
		}
		// Passes within one aggregate must agree on what their native score
		// even means. A mixed unit (e.g. one pass tagged mips, another
		// seconds_lower_is_better) means the figures aren't comparable at
		// all - that is a real data inconsistency, not something a median
		// can paper over, so it is caught below rather than silently picking
		// whichever unit happened to come first.
		if r.Manifest.NativeScoreUnit != "" {
			if unit == "" {
				unit = r.Manifest.NativeScoreUnit
			} else if unit != r.Manifest.NativeScoreUnit {
				unitConflict = true
			}
		}
	}

	a.NativeScoreUnit = unit
	a.FPSAvg = med(fps)
	a.FPS1PercentLow = med(lows)
	a.PacingMs = med(pacing)
	a.NativeScore = med(native)
	// The variance band must watch whichever series this aggregate is
	// actually reporting. A synthetic workload never has a frametime trace
	// (fps is all zeros, so FPSAvg == 0), and computing spread from that
	// all-zero series always yields 0 - a noisy set of native-score passes
	// would silently sail through the band with no diagnostic. Fall back to
	// the native scores in that case so the gate can actually fire for
	// trace-less workloads too.
	a.SpreadPct = spread(fps)
	if a.FPSAvg == 0 {
		a.SpreadPct = spread(native)
	}

	// A synthetic (Blender, y-cruncher, 7-Zip) emits a native score instead of
	// a frametime trace, so FPSAvg == 0 for it is expected, not a failure.
	// Only when NEITHER figure is present is the run genuinely unscoreable.
	// Guarded like the gates above: the first invalidity reason recorded wins,
	// so this must not clobber a real gate failure already set.
	if a.InvalidReason == "" && a.FPSAvg == 0 && a.NativeScore == 0 {
		a.InvalidReason = "no fps and no native score"
	}

	if a.InvalidReason == "" && unitConflict {
		a.InvalidReason = fmt.Sprintf("passes disagree on native_score_unit for %s", a.Workload)
	}

	if a.InvalidReason == "" && a.SpreadPct > opts.MaxSpreadPct {
		a.InvalidReason = fmt.Sprintf("spread %.1f%% exceeds %.1f%% band", a.SpreadPct, opts.MaxSpreadPct)
	}
	a.Valid = a.InvalidReason == ""
	return a
}

// quarantineNote renders the parenthetical that distinguishes "you never
// captured enough passes" from "you captured enough, but some were excluded" -
// two different operator actions, so the reason string must not conflate them.
func quarantineNote(n int) string {
	if n == 0 {
		return ""
	}
	return fmt.Sprintf(" (%d excluded by quarantine)", n)
}

func med(in []float64) float64 {
	if len(in) == 0 {
		return 0
	}
	s := append([]float64(nil), in...)
	sort.Float64s(s)
	return s[len(s)/2]
}

// spread is the maximum relative deviation from the median, as a percentage
// of the median: max(|max-median|, |median-min|) / median * 100.
//
// This used to be the half-range, (max-min)/2/median, on the assumption that
// variation is symmetric about the median. It isn't always: for 60/60/90
// (median 60) the half-range reports 25% even though the outlying pass is
// actually 50% above the median. Halving the full range averages the two
// sides together, so a large one-sided outlier gets diluted by the other,
// quiet side and can slip under maxSpreadPct even though one pass alone
// blew through the band. Checking each side independently and keeping the
// worse one closes that gap: maxSpreadPct is a +/- band around the median
// (e.g. "5%" means passes may sit up to 5% above or below it), and a pass
// that violates the band on either side alone must fail regardless of how
// close the other passes sit to the center.
func spread(in []float64) float64 {
	if len(in) < 2 {
		return 0
	}
	s := append([]float64(nil), in...)
	sort.Float64s(s)
	m := s[len(s)/2]
	if m == 0 {
		return 0
	}
	hi := s[len(s)-1] - m
	lo := m - s[0]
	worst := hi
	if lo > worst {
		worst = lo
	}
	return worst / m * 100
}
