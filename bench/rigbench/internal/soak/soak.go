// Package soak logs temps, clocks, power, fan speed and (given a source)
// noise on a continuous wall-clock timeline for hours, independent of any
// benchmark. Its purpose is acoustic: find the point under sustained load
// where the fan becomes audible and line it up against thermals and clocks.
//
// The timeline is a CSV flushed on every row, so a crash or a pulled plug
// eight hours in loses at most one tick. Operator annotations ("fan audible
// from the couch") arrive two ways - live, via a marks file the loop polls,
// or after the fact via Annotate - and both land in the same `event` column,
// which is the whole point: the note has to survive into the file that gets
// charted.
package soak

import (
	"bufio"
	"encoding/csv"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/sensors"
)

// Header is the timeline CSV layout. Every telemetry column is an EMPTY cell
// when the channel is absent - never 0.
var Header = []string{
	"at", "elapsed_s",
	"gpu_power_w", "gpu_temp_c", "gpu_clock_mhz", "gpu_busy_pct",
	"cpu_temp_c", "fan_rpm", "gpu_fan_rpm", "wall_power_w",
	"noise_dba", "event",
}

// TimeLayout is the `at` column format (UTC, millisecond precision).
const TimeLayout = "2006-01-02T15:04:05.000Z"

// Row is one timeline tick.
type Row struct {
	At       time.Time
	Elapsed  time.Duration
	Sample   sensors.Sample
	NoiseDBA *float64
	Event    string
}

// Fields renders a row in Header order.
func (r Row) Fields() []string {
	s := r.Sample
	cell := func(ch sensors.Channel, format string) string {
		if v, ok := sampleValue(s, ch); ok {
			return fmt.Sprintf(format, v)
		}
		return ""
	}
	noise := ""
	if r.NoiseDBA != nil {
		noise = fmt.Sprintf("%.1f", *r.NoiseDBA)
	}
	return []string{
		r.At.UTC().Format(TimeLayout),
		fmt.Sprintf("%.1f", r.Elapsed.Seconds()),
		cell(sensors.ChanGPUPower, "%.2f"),
		cell(sensors.ChanGPUTemp, "%.2f"),
		cell(sensors.ChanGPUClock, "%.1f"),
		cell(sensors.ChanGPUBusy, "%.0f"),
		cell(sensors.ChanCPUTemp, "%.2f"),
		cell(sensors.ChanFan, "%.0f"),
		cell(sensors.ChanGPUFan, "%.0f"),
		cell(sensors.ChanWallPower, "%.2f"),
		noise,
		r.Event,
	}
}

// sampleValue mirrors sensors.Sample's presence rule through the exported
// surface: a marked channel is present even at zero.
func sampleValue(s sensors.Sample, ch sensors.Channel) (float64, bool) {
	var v float64
	switch ch {
	case sensors.ChanGPUPower:
		v = s.GPUPowerW
	case sensors.ChanGPUTemp:
		v = s.GPUTempC
	case sensors.ChanGPUClock:
		v = s.GPUClockMHz
	case sensors.ChanGPUBusy:
		v = s.GPUBusyPct
	case sensors.ChanCPUTemp:
		v = s.CPUTempC
	case sensors.ChanFan:
		v = s.FanRPM
	case sensors.ChanGPUFan:
		v = s.GPUFanRPM
	case sensors.ChanWallPower:
		v = s.WallPowerW
	}
	return v, s.Has(ch) || v != 0
}

// Writer appends rows to a timeline CSV, flushing each one.
type Writer struct {
	f  *os.File
	bw *bufio.Writer
	cw *csv.Writer
}

// Create opens (or truncates) a timeline and writes the header.
func Create(path string) (*Writer, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.Create(path)
	if err != nil {
		return nil, err
	}
	w := &Writer{f: f, bw: bufio.NewWriter(f)}
	w.cw = csv.NewWriter(w.bw)
	if err := w.cw.Write(Header); err != nil {
		f.Close()
		return nil, err
	}
	return w, w.flush()
}

// Append reopens an existing timeline for further rows (resume after a
// crash). The header is assumed present.
func Append(path string) (*Writer, error) {
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	w := &Writer{f: f, bw: bufio.NewWriter(f)}
	w.cw = csv.NewWriter(w.bw)
	return w, nil
}

// WriteRow writes and flushes one row to disk.
func (w *Writer) WriteRow(r Row) error {
	if err := w.cw.Write(r.Fields()); err != nil {
		return err
	}
	return w.flush()
}

func (w *Writer) flush() error {
	w.cw.Flush()
	if err := w.cw.Error(); err != nil {
		return err
	}
	if err := w.bw.Flush(); err != nil {
		return err
	}
	return w.f.Sync()
}

// Close flushes and closes the file.
func (w *Writer) Close() error {
	if err := w.flush(); err != nil {
		w.f.Close()
		return err
	}
	return w.f.Close()
}

// ReadTimeline parses a timeline CSV into header + rows (as strings).
func ReadTimeline(r io.Reader) (header []string, rows [][]string, err error) {
	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1
	all, err := cr.ReadAll()
	if err != nil {
		return nil, nil, err
	}
	if len(all) == 0 {
		return nil, nil, fmt.Errorf("soak: empty timeline")
	}
	return all[0], all[1:], nil
}

// ParseAt reads an `at` cell.
func ParseAt(s string) (time.Time, error) {
	if t, err := time.Parse(TimeLayout, s); err == nil {
		return t, nil
	}
	return time.Parse(time.RFC3339Nano, s)
}

// ParseElapsed reads an `elapsed_s` cell.
func ParseElapsed(s string) (float64, error) { return strconv.ParseFloat(strings.TrimSpace(s), 64) }
