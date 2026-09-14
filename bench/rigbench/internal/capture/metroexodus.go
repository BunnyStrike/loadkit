package capture

import (
	"encoding/csv"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
)

// metroExodusMaxPlausibleFrametimeMs is the ceiling above which a per-frame
// frametime is treated as corruption rather than a real (if dramatic) stutter
// and dropped. 10 s mirrors cyberpunk.go's cyberpunkMaxPlausibleFrametimeMs: a
// genuine present interval - even a severe hitch - is far below it, so a value
// past it is a glitch (e.g. a loading pause counted as one frame), not gameplay.
const metroExodusMaxPlausibleFrametimeMs = 10000

// isImplausibleMetroFrametime reports whether a computed frametime (ms) cannot
// be a real presented frame: non-positive, NaN, Inf, or beyond the ceiling.
func isImplausibleMetroFrametime(ft float64) bool {
	return ft <= 0 || ft > metroExodusMaxPlausibleFrametimeMs || math.IsNaN(ft) || math.IsInf(ft, 0)
}

// metroExodusFrameCol, metroExodusFPSCol, and metroExodusTimeCol are the
// column names in Metro Exodus's own benchmark-mode CSV output (the game's
// desktop benchmark GUI, "res_csv" export), matched by NAME - the standing
// rule (mangohud.go, alienisolation.go) - never by fixed offset:
//
//	frame, fps, time
//	0, 46.35424, 0
//	1, 43.16298, 0.023168
//
// `frame` is an ordinal counter this adapter does not need (Frame.TimeMs
// already orders the trace). `time` is CUMULATIVE seconds elapsed since the
// benchmark started. `fps` is the INSTANTANEOUS framerate for that single
// frame, not a running average - verified against the real fixture:
// fps[1]=43.16298 == 1/(time[1]-time[0]) == 1/0.023168.
const (
	metroExodusFrameCol = "frame"
	metroExodusFPSCol   = "fps"
	metroExodusTimeCol  = "time"
)

type metroExodus struct{}

// NewMetroExodus returns the adapter for Metro Exodus's own benchmark-mode
// CSV output (the desktop benchmark GUI's "res_csv" export).
func NewMetroExodus() Adapter { return metroExodus{} }

func (metroExodus) Name() string { return "metro-exodus" }

// Parse turns a Metro Exodus benchmark CSV into a Trace.
//
// Unlike Alien: Isolation (alienisolation.go) or a Source-engine timedemo
// (sourcetimedemo.go), this format IS per-frame data: every row is one
// presented frame, not a scene/run average, so this adapter sets
// Aggregate=false and metrics.Compute produces the FULL metric set for the
// resulting Trace (percentile lows, stutter, pacing, cap/regime detection) -
// there is no aggregate-only shortcut to take here.
//
// One Frame is built per data row:
//   - TimeMs = the row's `time` column (cumulative seconds since the
//     benchmark started) * 1000.
//   - FrametimeMs = 1000 / the row's `fps` column (instantaneous fps for
//     that frame).
//
// TimeMs and FrametimeMs come from two DIFFERENT columns (`time` and `fps`),
// and they agree only closely, not exactly: `fps` is the game's own
// instantaneous framerate for the frame, which tracks 1/(time[i]-time[i-1])
// but is not byte-for-byte its reciprocal (measured on the real fixture the
// two disagree by up to ~0.1 ms per frame). That is fine here because this
// adapter, like cyberpunk.go, runs NO corruption pass: trace.go's
// isCorruptFrametime / isImplausibleForSpan are wired only into mangohud.go
// (a hand capture that can leak an absolute clock into the frametime cell) -
// Metro's benchmark writer is the game's own clean per-frame output, so no
// frame here is ever marked Corrupt. The only guard is the plausibility
// ceiling below (mirroring cyberpunk.go): an obviously-corrupt frametime
// (non-positive, NaN, Inf, or > metroExodusMaxPlausibleFrametimeMs) is
// dropped, while a genuine multi-hundred-ms stutter is KEPT - hiding real
// stutters would understate how badly a machine ran.
//
// A row with an implausible/non-numeric fps (which would divide by zero or
// yield a junk frametime) or a non-numeric time is skipped rather than
// failing the whole parse - a single malformed row should not discard an
// otherwise-good multi-thousand-frame trace. If the header is missing `fps`
// or `time`, or every row turns out to be unusable, this returns an error:
// never emit an empty trace silently.
func (metroExodus) Parse(r io.Reader) (Trace, error) {
	tr := Trace{Source: "metro-exodus", Aggregate: false, Extra: map[string][]float64{}}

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

	fpsCol, timeCol := -1, -1
	for i, name := range header {
		trimmed := strings.ToLower(strings.TrimSpace(name))
		switch trimmed {
		case metroExodusFPSCol:
			fpsCol = i
		case metroExodusTimeCol:
			timeCol = i
		case metroExodusFrameCol:
			// recognised but unused - see doc comment above.
		}
	}
	if fpsCol == -1 || timeCol == -1 {
		return tr, fmt.Errorf("%w: header %v", ErrUnknownHeader, header)
	}

	for _, row := range rows {
		if len(row) <= fpsCol || len(row) <= timeCol {
			continue // short/blank row
		}

		fps, err := strconv.ParseFloat(strings.TrimSpace(row[fpsCol]), 64)
		if err != nil || fps <= 0 {
			continue // non-numeric or would divide by zero
		}
		timeSec, err := strconv.ParseFloat(strings.TrimSpace(row[timeCol]), 64)
		if err != nil {
			continue // non-numeric cumulative time
		}

		frametimeMs := 1000.0 / fps
		if isImplausibleMetroFrametime(frametimeMs) {
			continue // corrupt frametime - see isImplausibleMetroFrametime
		}

		tr.Frames = append(tr.Frames, Frame{
			TimeMs:      timeSec * 1000,
			FrametimeMs: frametimeMs,
		})
	}

	if len(tr.Frames) == 0 {
		return tr, fmt.Errorf("metro-exodus: no valid per-frame rows found (every row had fps<=0 or a non-numeric field)")
	}

	return tr, nil
}
