package capture

import (
	"encoding/csv"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
)

// sottrMaxPlausibleFrametimeMs is the ceiling above which a frametime is
// treated as a load pause rather than a real (if dramatic) stutter, and
// dropped. 10 s mirrors metroexodus.go and cyberpunk.go.
//
// Unlike those two, this ceiling is not merely defensive here - SOTTR is KNOWN
// to emit a value past it. The game's PER-SCENE logs
// (`<run>_feral_<scene>_benchmark<ts>.txt`, EventType/Value/FrameNum) record
// the level-load time as frame 0's frame_time_ms: 377405.06 ms on the captured
// 2026-07-30 run. That single fictional "frame" is why the game's own summary
// reports "Min FPS: 0.0" for every run. The combined frametimes log this
// adapter targets does not contain it (its worst delta across all five
// captured runs is 52.8 ms), but the ceiling means feeding a per-scene file
// here cannot smuggle a 377-second "frame" into the percentile lows.
const sottrMaxPlausibleFrametimeMs = 10000

// isImplausibleSOTTRFrametime reports whether a frametime (ms) cannot be a
// real presented frame: non-positive, NaN, Inf, or beyond the ceiling.
//
// Non-positive covers the log's first data row, whose Delta is always 0.000
// (see sottr.Parse) - that row is the trace origin, not a presented frame.
func isImplausibleSOTTRFrametime(ft float64) bool {
	return ft <= 0 || ft > sottrMaxPlausibleFrametimeMs || math.IsNaN(ft) || math.IsInf(ft, 0)
}

// sottrFrameCol, sottrTimeCol, sottrDeltaCol, and sottrMemoryCol are the
// column names in Shadow of the Tomb Raider's own benchmark frametimes log
// (Feral's Linux port; written to
// `~/.local/share/feral-interactive/Shadow of the Tomb Raider/SaveData/`),
// matched by NAME - the standing rule (mangohud.go, alienisolation.go,
// metroexodus.go) - never by fixed offset:
//
//	Frame, Time (ms), Delta (ms) , Memory (mb)
//	    1, 0.000, 0.000,3699
//	    2,10.478,10.478,6400
//	    3,26.944,16.466,6400
//
// Note the header's inconsistent spacing (a trailing space inside
// "Delta (ms) ", a leading one on " Time (ms)") and the data rows'
// right-aligned padding - hence the trim-and-fold match below.
//
// `Frame` is a 1-based ordinal this adapter does not need (Frame.TimeMs
// already orders the trace). `Time (ms)` is CUMULATIVE milliseconds since the
// benchmark started. `Delta (ms)` is the present interval for that single
// frame. The two are the same measurement told two ways and reconcile
// closely: across all five captured runs the summed Delta column reconstructs
// the Time span to within 0.1 ms of ~157,200 ms.
//
// One log covers the whole three-scene benchmark run end to end, and the Time
// column stays monotonic across the scene boundaries (verified: zero
// backsteps in every captured run), so no per-scene stitching is needed.
const (
	sottrFrameCol  = "frame"
	sottrTimeCol   = "time (ms)"
	sottrDeltaCol  = "delta (ms)"
	sottrMemoryCol = "memory (mb)"
)

type sottr struct{}

// NewSOTTR returns the adapter for Shadow of the Tomb Raider's own benchmark
// frametimes log (Feral Interactive's Linux port).
func NewSOTTR() Adapter { return sottr{} }

func (sottr) Name() string { return "sottr" }

// Parse turns a SOTTR benchmark frametimes log into a Trace.
//
// Like Metro Exodus (metroexodus.go) and unlike Alien: Isolation
// (alienisolation.go) or a Source-engine timedemo (sourcetimedemo.go), this
// format IS per-frame data: every row is one presented frame, not a scene or
// run average. So this adapter sets Aggregate=false and metrics.Compute
// produces the FULL metric set (percentile lows, stutter, pacing, cap/regime
// detection) - there is no aggregate-only shortcut to take here.
//
// One Frame is built per data row:
//   - TimeMs = the row's `Time (ms)` column (already milliseconds, cumulative
//     since the benchmark started), used verbatim.
//   - FrametimeMs = the row's `Delta (ms)` column, used verbatim.
//
// Both come straight from the file with no arithmetic, which is why - like
// cyberpunk.go and metroexodus.go - this adapter runs NO corruption pass:
// trace.go's isCorruptFrametime / isImplausibleForSpan are wired only into
// mangohud.go, a hand capture that can leak an absolute clock into the
// frametime cell. This is the game's own clean per-frame writer, so no frame
// here is ever marked Corrupt. The only guard is the plausibility ceiling
// (see isImplausibleSOTTRFrametime): a load pause or junk value is dropped,
// while a genuine multi-hundred-millisecond stutter is KEPT, because hiding
// real stutters would understate how badly a machine ran.
//
// `Memory (mb)` is carried into Extra["memory_mb"], appended in lockstep with
// the frames that survive, so index i of the series always describes
// Frames[i]. Per Trace.Extra's contract this is a platform-only series and
// must never enter a cross-platform comparison (spec §A3).
//
// A row with a non-numeric or implausible field is skipped rather than
// failing the whole parse - a single malformed row should not discard an
// otherwise-good 12,000-frame trace. If the header is missing `Time (ms)` or
// `Delta (ms)`, or every row turns out to be unusable, this returns an error:
// never emit an empty trace silently.
func (sottr) Parse(r io.Reader) (Trace, error) {
	tr := Trace{Source: "sottr", Aggregate: false, Extra: map[string][]float64{}}

	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1
	all, err := cr.ReadAll()
	if err != nil {
		return tr, err
	}
	if len(all) == 0 {
		return tr, ErrUnknownHeader
	}
	header := all[0]
	rows := all[1:]

	timeCol, deltaCol, memCol := -1, -1, -1
	for i, name := range header {
		switch strings.ToLower(strings.TrimSpace(name)) {
		case sottrTimeCol:
			timeCol = i
		case sottrDeltaCol:
			deltaCol = i
		case sottrMemoryCol:
			memCol = i
		case sottrFrameCol:
			// recognised but unused - see the column doc above.
		}
	}
	if timeCol == -1 || deltaCol == -1 {
		return tr, fmt.Errorf("%w: header %v", ErrUnknownHeader, header)
	}

	var mem []float64
	for _, row := range rows {
		if len(row) <= timeCol || len(row) <= deltaCol {
			continue // short/blank row
		}

		timeMs, err := strconv.ParseFloat(strings.TrimSpace(row[timeCol]), 64)
		if err != nil {
			continue // non-numeric cumulative time
		}
		frametimeMs, err := strconv.ParseFloat(strings.TrimSpace(row[deltaCol]), 64)
		if err != nil {
			continue // non-numeric delta
		}
		if isImplausibleSOTTRFrametime(frametimeMs) {
			continue // origin row, load pause, or junk - see isImplausibleSOTTRFrametime
		}

		tr.Frames = append(tr.Frames, Frame{TimeMs: timeMs, FrametimeMs: frametimeMs})

		if memCol != -1 && len(row) > memCol {
			// A missing/unparseable memory cell must not shift the series out
			// of step with Frames, so record NaN rather than skipping it.
			mb, err := strconv.ParseFloat(strings.TrimSpace(row[memCol]), 64)
			if err != nil {
				mb = math.NaN()
			}
			mem = append(mem, mb)
		}
	}

	if len(tr.Frames) == 0 {
		return tr, fmt.Errorf("sottr: no valid per-frame rows found (every row had a non-numeric or implausible Time/Delta)")
	}
	if len(mem) == len(tr.Frames) {
		tr.Extra["memory_mb"] = mem
	}

	return tr, nil
}
