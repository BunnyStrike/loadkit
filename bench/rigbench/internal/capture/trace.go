// Package capture normalises frame-timing logs from platform-specific tools
// into one canonical trace. Only the present interval is comparable across
// platforms (spec §A3); anything richer lives in Extra and is platform-only.
package capture

import "math"

// Frame is one presented frame.
type Frame struct {
	// TimeMs is milliseconds since the start of the trace. This is the
	// TRUSTWORTHY column: on MangoHud logs it comes from the `elapsed`
	// field, which is monotonic and matches wall-clock (the findings log,
	// "MangoHud log format" - a 60s capture's last row reads 60000110441ns
	// == 60.0001s). Corruption detection below is anchored to this field,
	// never the other way around.
	TimeMs float64
	// FrametimeMs is the present interval for this frame. This is the ONLY
	// field comparable across operating systems.
	FrametimeMs float64
	// Corrupt marks a frame whose reported FrametimeMs disagrees with the
	// elapsed-time delta from the previous frame by far more than any real
	// present interval plausibly could. See isCorruptFrametime for the rule
	// and the findings log ("MangoHud absolute-clock leak") for the diagnosed
	// root cause. Corrupt frames stay IN Frames - the parser reports what
	// the file contains - and are excluded only by Trace.ValidFrames.
	Corrupt bool
}

// Trace is a full capture from one run.
type Trace struct {
	Source      string // "mangohud" | "presentmon" | "cyberpunk-benchmark"
	ToolVersion string // recorded so a metric traces to its parser input
	Platform    string // GOOS of the capturing machine

	// Frames is every parsed frame, in file order. It INCLUDES corrupt
	// frames (Frame.Corrupt) - this is a faithful, complete parse of the
	// file, not a filtered view. Computing any metric from FrametimeMs
	// (percentiles, 1%/0.1% lows, averages) by iterating Frames directly
	// reproduces the exact fabricated-number bug this package's corruption
	// detection exists to prevent. Use ValidFrames() instead - see also
	// HasCorruption() for a cheap way to notice a trace needs the filtered
	// view before computing anything from it.
	Frames []Frame

	// CorruptFrames is len(Frames) that have Corrupt == true. Tracked
	// alongside Frames so callers can report the count without re-scanning.
	CorruptFrames int

	// Extra holds platform-only series keyed by name (e.g. "gpu_busy_ms").
	// NEVER use these in a cross-platform comparison (spec §A3).
	Extra map[string][]float64

	// Aggregate marks a trace whose Frames are per-SCENE or per-run AGGREGATE
	// values (each "frame" is a scene's average), not per-frame samples — e.g.
	// Alien: Isolation's benchmark CSV, which reports 5 scene averages + a
	// summary, or a Source-engine timedemo's single average. Throughput
	// (FPSAvg) is still meaningful; the DISTRIBUTION figures (percentile lows,
	// stutter, pacing, cap/regime detection) are NOT — there is no per-frame
	// data to derive them from — so metrics.Compute must skip them for an
	// aggregate trace rather than compute a fabricated percentile.
	Aggregate bool
}

// DurationMs is wall time covered by the trace. It deliberately keeps using
// the full Frames span (including corrupt rows), because it is built from
// TimeMs - the trustworthy elapsed column - which corruption never touches
// (only the frametime column leaks the absolute clock; the findings log). A
// corrupt row's own elapsed value is fine; only its frametime is fiction.
func (t Trace) DurationMs() float64 {
	if len(t.Frames) == 0 {
		return 0
	}
	return t.Frames[len(t.Frames)-1].TimeMs - t.Frames[0].TimeMs
}

// ValidFrames returns Frames with corrupt rows excluded. Use this - never
// Frames directly - to compute any metric derived from FrametimeMs (percentiles,
// 1%/0.1% lows, averages). Frames itself stays a faithful, complete parse of
// the file; filtering happens only here, at the point of use.
func (t Trace) ValidFrames() []Frame {
	out := make([]Frame, 0, len(t.Frames)-t.CorruptFrames)
	for _, f := range t.Frames {
		if !f.Corrupt {
			out = append(out, f)
		}
	}
	return out
}

// HasCorruption reports whether any frame in the trace was flagged Corrupt.
// It exists so downstream code has an obvious, greppable check to reach for
// before computing a metric from FrametimeMs - a prompt to use ValidFrames()
// instead of Frames when it matters.
func (t Trace) HasCorruption() bool {
	return t.CorruptFrames > 0
}

// corruptFrametimeToleranceMs is the detection threshold, compared against
// the DIFFERENCE between a frame's reported FrametimeMs and the elapsed-time
// delta from the previous frame (both trustworthy - see Frame.TimeMs doc).
// This value is CHOSEN, not derived from data: for a genuine frame, present
// interval and elapsed delta are the same measurement told two ways, so they
// agree to well under 1ms in every real fixture sampled (observed agreement:
// <0.01ms, e.g. FrametimeMs=6.21595 vs elapsed delta 6.218423ms). The
// diagnosed corruption (the findings log: MangoHud intermittently writes its
// ~11.3-hour monotonic uptime into the frametime cell instead of a per-frame
// delta) disagrees by roughly 40,000,000ms against an elapsed delta of
// ~20ms - about 2 million times over. That leaves an empty margin of about
// nine orders of magnitude (real jitter <0.01ms, corruption ~4x10^7ms)
// between "definitely genuine" and "definitely corrupt", with no data point
// anywhere in between to derive a threshold from. 1000ms is a value picked
// to sit safely inside that empty margin, not a number read off a
// measurement: any threshold from roughly 1ms to 1,000,000ms would draw the
// same line. A genuine stutter - even a dramatic multi-second one - keeps
// that same near-zero agreement, because the elapsed clock advances by
// exactly however long the frame took, so a 500ms genuine stutter
// (disagreement ~0) and an 11-hour corrupt cell (disagreement
// ~40,700,000ms) are never a close call against it either way.
const corruptFrametimeToleranceMs = 1000

// isCorruptFrametime reports whether frametimeMs is implausible given the
// elapsed-time delta (elapsedDeltaMs) to the previous frame. See
// corruptFrametimeToleranceMs for the rule and its justification.
func isCorruptFrametime(elapsedDeltaMs, frametimeMs float64) bool {
	return math.Abs(frametimeMs-elapsedDeltaMs) > corruptFrametimeToleranceMs
}

// isImplausibleForSpan reports whether a single frame's reported
// FrametimeMs is implausible given totalSpanMs, the trace's total elapsed
// span (Trace.DurationMs()). No genuine frame can take longer to present
// than the entire capture ran, so this needs no predecessor to check - which
// is exactly what makes it able to catch a corrupt FIRST row: isCorruptFrametime
// structurally cannot, because frame 0 has no previous frame to diff
// against, and leaving it unconditionally Corrupt=false would let a corrupt
// first row through undetected.
//
// totalSpanMs <= 0 means the span is zero or unknown - a single-row file
// (nothing to span), or every row sharing one elapsed timestamp. There is no
// meaningful "longer than the capture" bound to check in that case, so this
// rule deliberately reports false and leaves the frame's corruption status
// to isCorruptFrametime alone (which is itself inapplicable to a frame with
// no predecessor, so a single-row trace's one frame stays Corrupt=false by
// default - there is no second frame to cross-check it against by any rule
// in this package). This can never fire on real MangoHud data: the
// diagnosed corruption reports ~40,700,000ms against captures that run
// seconds to minutes, roughly six orders of magnitude apart.
func isImplausibleForSpan(frametimeMs, totalSpanMs float64) bool {
	if totalSpanMs <= 0 {
		return false
	}
	return frametimeMs > totalSpanMs
}
