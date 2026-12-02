package capture

import (
	"encoding/csv"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
)

// unit converts a raw logged value into milliseconds.
type unit float64

const (
	unitMillis unit = 1
	unitNanos  unit = 1e-6
)

// mangoHudLayout describes one known MangoHud CSV layout. Recorded from real
// logs in the findings log - never inferred.
type mangoHudLayout struct {
	frametimeCol  string
	frametimeUnit unit
	elapsedCol    string
	elapsedUnit   unit
}

// knownLayouts is matched against the real header. Add an entry when a new
// MangoHud version is observed; do NOT loosen the matching.
//
// frametime is milliseconds, not microseconds (the findings log, Device A /
// SteamOS Navi 33: fps=141.938, frametime=7.04531, and 1000/141.938 = 7.045).
// elapsed is nanoseconds (a 60s capture's last row reads 60000110441 ==
// 60.0001s).
var knownLayouts = []mangoHudLayout{
	{frametimeCol: "frametime", frametimeUnit: unitMillis, elapsedCol: "elapsed", elapsedUnit: unitNanos},
}

type mangoHud struct{}

// NewMangoHud returns the MangoHud log adapter.
func NewMangoHud() Adapter { return mangoHud{} }

func (mangoHud) Name() string { return "mangohud" }

func (m mangoHud) Parse(r io.Reader) (Trace, error) {
	tr := Trace{Source: "mangohud", Extra: map[string][]float64{}}

	header, rows, err := readCSVSkippingPreamble(r)
	if err != nil {
		return tr, err
	}

	idx := map[string]int{}
	for i, name := range header {
		idx[strings.ToLower(strings.TrimSpace(name))] = i
	}

	layout, ok := matchLayout(idx)
	if !ok {
		return tr, fmt.Errorf("%w: header %v", ErrUnknownHeader, header)
	}

	ftCol := idx[layout.frametimeCol]
	elCol := idx[layout.elapsedCol]

	// Telemetry columns MangoHud logs per frame. They are the only power and
	// thermal evidence a hand-captured log carries, so they are kept (one
	// value per parsed row, NaN for an unparseable cell) for a run record to
	// summarise. Only columns actually present in the header are kept - a log
	// without them yields no Extra entries, never fabricated ones.
	type extraCol struct {
		name string
		idx  int
	}
	var extras []extraCol
	for _, name := range mangoHudTelemetryColumns {
		if i, ok := idx[name]; ok {
			extras = append(extras, extraCol{name, i})
		}
	}

	for n, row := range rows {
		if len(row) <= ftCol || len(row) <= elCol {
			continue // trailing partial row from a killed capture
		}
		ft, err := strconv.ParseFloat(strings.TrimSpace(row[ftCol]), 64)
		if err != nil {
			return tr, fmt.Errorf("row %d: frametime %q: %w", n, row[ftCol], err)
		}
		el, err := strconv.ParseFloat(strings.TrimSpace(row[elCol]), 64)
		if err != nil {
			return tr, fmt.Errorf("row %d: elapsed %q: %w", n, row[elCol], err)
		}

		frame := Frame{
			TimeMs:      el * float64(layout.elapsedUnit),
			FrametimeMs: ft * float64(layout.frametimeUnit),
		}
		// The first frame has no predecessor, so there is no elapsed delta
		// to check it against here - isCorruptFrametime is structurally
		// inapplicable to it, and it is left Corrupt=false (the zero value)
		// by this rule. That is NOT the last word on frame 0: the
		// span-based pass below (isImplausibleForSpan) runs over every
		// frame, including this one, once the trace's total span is known,
		// and does not need a predecessor either. See trace.go.
		if len(tr.Frames) > 0 {
			prev := tr.Frames[len(tr.Frames)-1]
			elapsedDeltaMs := frame.TimeMs - prev.TimeMs
			frame.Corrupt = isCorruptFrametime(elapsedDeltaMs, frame.FrametimeMs)
		}
		if frame.Corrupt {
			tr.CorruptFrames++
		}
		tr.Frames = append(tr.Frames, frame)
		for _, ec := range extras {
			v := math.NaN()
			if ec.idx < len(row) {
				if f, perr := strconv.ParseFloat(strings.TrimSpace(row[ec.idx]), 64); perr == nil {
					v = f
				}
			}
			tr.Extra[ec.name] = append(tr.Extra[ec.name], v)
		}
	}

	// Second, independent corruption rule: a frame's reported FrametimeMs
	// can never exceed the capture's own total elapsed span. This needs no
	// predecessor, so - unlike the delta rule above - it also covers frame
	// 0, closing the gap where a corrupt first row would otherwise pass
	// through undetected (a single undetected corrupt frame is enough to
	// wreck the 0.1%-low metric this whole mechanism exists to protect).
	// Run as a second pass because the total span isn't known until every
	// row has been parsed.
	totalSpanMs := tr.DurationMs()
	for i := range tr.Frames {
		f := &tr.Frames[i]
		if f.Corrupt {
			continue // already flagged by the delta rule; don't double-count
		}
		if isImplausibleForSpan(f.FrametimeMs, totalSpanMs) {
			f.Corrupt = true
			tr.CorruptFrames++
		}
	}

	return tr, nil
}

func matchLayout(idx map[string]int) (mangoHudLayout, bool) {
	for _, l := range knownLayouts {
		_, hasFT := idx[l.frametimeCol]
		_, hasEL := idx[l.elapsedCol]
		if hasFT && hasEL {
			return l, true
		}
	}
	return mangoHudLayout{}, false
}

// readCSVSkippingPreamble finds the real header row. MangoHud writes a
// two-line system-info preamble before it (the findings log): a system-info
// header on line 1, system-info values on line 2, then the real per-frame
// header on line 3. The real header is the first row containing a column
// name we recognise ("frametime").
func readCSVSkippingPreamble(r io.Reader) ([]string, [][]string, error) {
	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1
	all, err := cr.ReadAll()
	if err != nil {
		return nil, nil, err
	}
	for i, row := range all {
		for _, cell := range row {
			if strings.EqualFold(strings.TrimSpace(cell), "frametime") {
				return row, all[i+1:], nil
			}
		}
	}
	if len(all) == 0 {
		return nil, nil, ErrUnknownHeader
	}
	return all[0], all[1:], nil
}

// mangoHudTelemetryColumns are the per-frame MangoHud columns worth keeping
// beyond frametime/elapsed. cpu_power is deliberately absent: on the Steam
// Machine it is 0 on every row (the findings log "CPU package power is genuinely
// unavailable"), and keeping a column that is always a placeholder invites a
// consumer to chart it.
var mangoHudTelemetryColumns = []string{"cpu_temp", "gpu_temp", "gpu_power", "gpu_core_clock", "gpu_load", "cpu_load"}
