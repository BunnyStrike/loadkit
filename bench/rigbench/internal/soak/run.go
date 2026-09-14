package soak

import (
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/sensors"
)

// NoiseProbe returns a sound level in dBA, or ok=false when no reading is
// available this tick. rigbench owns no meter; CommandNoise is the seam for
// whatever the operator has (a phone SPL app's HTTP endpoint, a USB meter's
// CLI) - anything that prints one number.
type NoiseProbe interface {
	Read() (dba float64, ok bool)
}

// CommandNoise runs a shell command per tick and parses the first float it
// prints.
type CommandNoise struct {
	Command string
	Timeout time.Duration
}

func (c CommandNoise) Read() (float64, bool) {
	timeout := c.Timeout
	if timeout == 0 {
		timeout = 2 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "sh", "-c", c.Command).Output()
	if err != nil {
		return 0, false
	}
	for _, tok := range strings.Fields(string(out)) {
		if v, err := strconv.ParseFloat(strings.Trim(tok, ",;"), 64); err == nil {
			return v, true
		}
	}
	return 0, false
}

// Options configures a soak session.
type Options struct {
	Out      string
	Interval time.Duration
	Duration time.Duration // 0 = until the context is cancelled
	Sources  []sensors.Source
	Noise    NoiseProbe // nil = no noise column
	Marks    string     // marks file to poll; "" = none
	Resume   bool       // append to an existing Out instead of truncating

	// OnRow, when set, is called after each row is written (progress output).
	OnRow func(r Row)
}

// Run samples until the duration elapses or ctx is cancelled. It returns
// the number of rows written. A cancelled context is a clean stop, not an
// error - the timeline on disk is complete up to the last tick.
func Run(ctx context.Context, o Options) (rows int, err error) {
	if o.Interval <= 0 {
		o.Interval = time.Second
	}
	if len(o.Sources) == 0 && o.Noise == nil {
		return 0, fmt.Errorf("soak: no telemetry sources and no noise probe - nothing to log")
	}
	var w *Writer
	if o.Resume {
		w, err = Append(o.Out)
	} else {
		w, err = Create(o.Out)
	}
	if err != nil {
		return 0, err
	}
	defer w.Close()

	start := time.Now()
	var deadline <-chan time.Time
	if o.Duration > 0 {
		deadline = time.After(o.Duration)
	}
	marks := &pendingMarks{path: o.Marks}
	tick := time.NewTicker(o.Interval)
	defer tick.Stop()

	emit := func(now time.Time) error {
		row := Row{At: now, Elapsed: now.Sub(start), Sample: sensors.Merge(o.Sources)}
		row.Sample.AtUnixMs = now.UnixMilli()
		if o.Noise != nil {
			if v, ok := o.Noise.Read(); ok {
				row.NoiseDBA = &v
			}
		}
		if due, merr := marks.take(now); merr == nil && len(due) > 0 {
			texts := make([]string, 0, len(due))
			for _, m := range due {
				texts = append(texts, m.Text)
			}
			row.Event = JoinEvents(texts...)
		}
		if err := w.WriteRow(row); err != nil {
			return err
		}
		rows++
		if o.OnRow != nil {
			o.OnRow(row)
		}
		return nil
	}

	// First row immediately: an operator starting a soak wants to see the
	// baseline, not wait one interval for evidence the loop is alive.
	if err := emit(time.Now()); err != nil {
		return rows, err
	}
	for {
		select {
		case <-ctx.Done():
			return rows, nil
		case <-deadline:
			return rows, nil
		case now := <-tick.C:
			if err := emit(now); err != nil {
				return rows, err
			}
		}
	}
}
