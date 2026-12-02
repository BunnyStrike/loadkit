// Package sensors samples power, thermal and fan telemetry alongside a run.
//
// Every channel is tracked with an explicit PRESENCE bit (Sample.Present)
// rather than inferred from a non-zero value. The distinction matters twice
// over: amdgpu genuinely reports a 0 MHz shader clock at idle (the findings log,
// "gpu_clock=0 false alarm"), so 0 can be a real reading; and a missing
// power1_average file must never masquerade as "0 W" (the findings log, doctor's
// gpu_power_field check). WriteCSV and Summarize both honour the bit: an
// absent channel is an empty cell / a nil stat, never a fabricated zero.
package sensors

import (
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"sync"
	"time"
)

// Channel identifies one telemetry quantity a Source may report.
type Channel uint8

const (
	ChanGPUPower Channel = iota
	ChanGPUTemp
	ChanGPUClock
	ChanGPUBusy
	ChanCPUTemp
	ChanFan
	ChanGPUFan
	ChanWallPower
	chanCount
)

// Sample is one merged reading across every source at one instant.
//
// TimeMs is the offset from the sampler's start (kept for the per-bundle
// sensors.csv, whose readers align it to the capture); AtUnixMs is the wall
// clock, which is what lets a run record pick "the samples between this
// pass's start and end events" and what a soak timeline charts against.
type Sample struct {
	TimeMs   int64 `json:"time_ms"`
	AtUnixMs int64 `json:"at_unix_ms,omitempty"`

	GPUPowerW   float64 `json:"gpu_power_w"`
	GPUTempC    float64 `json:"gpu_temp_c"`
	GPUClockMHz float64 `json:"gpu_clock_mhz"`
	GPUBusyPct  float64 `json:"gpu_busy_pct,omitempty"`
	CPUTempC    float64 `json:"cpu_temp_c,omitempty"`
	FanRPM      float64 `json:"fan_rpm,omitempty"`
	GPUFanRPM   float64 `json:"gpu_fan_rpm,omitempty"`
	WallPowerW  float64 `json:"wall_power_w"`

	// Present is a bitmask of Channels that were actually read this tick.
	Present uint16 `json:"present,omitempty"`
}

func (s *Sample) mark(chs ...Channel) {
	for _, c := range chs {
		s.Present |= 1 << c
	}
}

// Has reports whether ch was read (not merely non-zero) in this sample.
func (s Sample) Has(ch Channel) bool { return s.Present&(1<<ch) != 0 }

// value returns the channel's reading and whether it should be considered
// present. A marked channel is present even at 0; an unmarked non-zero value
// is treated as present for compatibility with samples built before the
// presence bit existed (the old sampler only ever copied > 0 readings, so an
// unmarked 0 was always "absent").
func (s Sample) value(ch Channel) (float64, bool) {
	var v float64
	switch ch {
	case ChanGPUPower:
		v = s.GPUPowerW
	case ChanGPUTemp:
		v = s.GPUTempC
	case ChanGPUClock:
		v = s.GPUClockMHz
	case ChanGPUBusy:
		v = s.GPUBusyPct
	case ChanCPUTemp:
		v = s.CPUTempC
	case ChanFan:
		v = s.FanRPM
	case ChanGPUFan:
		v = s.GPUFanRPM
	case ChanWallPower:
		v = s.WallPowerW
	}
	return v, s.Has(ch) || v != 0
}

func (s *Sample) set(ch Channel, v float64) {
	switch ch {
	case ChanGPUPower:
		s.GPUPowerW = v
	case ChanGPUTemp:
		s.GPUTempC = v
	case ChanGPUClock:
		s.GPUClockMHz = v
	case ChanGPUBusy:
		s.GPUBusyPct = v
	case ChanCPUTemp:
		s.CPUTempC = v
	case ChanFan:
		s.FanRPM = v
	case ChanGPUFan:
		s.GPUFanRPM = v
	case ChanWallPower:
		s.WallPowerW = v
	}
	s.mark(ch)
}

// Source is one telemetry provider (GPU hwmon, CPU temp, fans, wall meter).
type Source interface {
	Name() string
	Read() (Sample, error)
}

// PowerSource classifies what the sample set can say about power (§A4):
// a wall meter measures the whole machine; a GPU hwmon node only the GPU.
func PowerSource(sources []Source) string {
	hasGPU := false
	for _, s := range sources {
		switch s.Name() {
		case "wall":
			return "wall"
		case "hwmon", "nvml":
			hasGPU = true
		}
	}
	if hasGPU {
		return "gpu-only"
	}
	return "none"
}

// Merge reads every source once and folds the present channels into
// one wall-clock-stamped sample. A source that errors contributes nothing
// this tick - its channels stay absent rather than stale or zero.
func Merge(sources []Source) Sample {
	merged := Sample{AtUnixMs: time.Now().UnixMilli()}
	for _, src := range sources {
		v, err := src.Read()
		if err != nil {
			continue
		}
		for ch := Channel(0); ch < chanCount; ch++ {
			if val, ok := v.value(ch); ok {
				merged.set(ch, val)
			}
		}
	}
	return merged
}

// Sampler polls its sources on an interval until Stop.
type Sampler struct {
	sources  []Source
	interval time.Duration

	mu      sync.Mutex
	samples []Sample

	stop     chan struct{}
	done     chan struct{}
	stopOnce sync.Once
}

func NewSampler(sources []Source, interval time.Duration) *Sampler {
	return &Sampler{sources: sources, interval: interval}
}

func (s *Sampler) Start() {
	s.stop = make(chan struct{})
	s.done = make(chan struct{})
	start := time.Now()
	go func() {
		defer close(s.done)
		t := time.NewTicker(s.interval)
		defer t.Stop()
		for {
			select {
			case <-s.stop:
				return
			case <-t.C:
				merged := Merge(s.sources)
				merged.TimeMs = time.Since(start).Milliseconds()
				s.mu.Lock()
				s.samples = append(s.samples, merged)
				s.mu.Unlock()
			}
		}
	}()
}

// Stop ends sampling and returns everything collected. Safe to call twice.
func (s *Sampler) Stop() []Sample {
	if s.stop != nil {
		s.stopOnce.Do(func() { close(s.stop) })
		<-s.done
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.samples
}

// csvColumns is the sensors.csv layout. The first five columns are the
// original layout (time_ms, gpu_power_w, gpu_temp_c, gpu_clock_mhz,
// wall_power_w) so an existing reader positioned by index keeps working; the
// channels added for the video pipeline follow.
var csvColumns = []struct {
	name   string
	ch     Channel
	format string
}{
	{"gpu_power_w", ChanGPUPower, "%.2f"},
	{"gpu_temp_c", ChanGPUTemp, "%.2f"},
	{"gpu_clock_mhz", ChanGPUClock, "%.1f"},
	{"wall_power_w", ChanWallPower, "%.2f"},
	{"gpu_busy_pct", ChanGPUBusy, "%.0f"},
	{"cpu_temp_c", ChanCPUTemp, "%.2f"},
	{"fan_rpm", ChanFan, "%.0f"},
	{"gpu_fan_rpm", ChanGPUFan, "%.0f"},
}

// CSVHeader is the sensors.csv header row.
func CSVHeader() []string {
	h := []string{"time_ms"}
	for _, c := range csvColumns[:4] {
		h = append(h, c.name)
	}
	h = append(h, "at")
	for _, c := range csvColumns[4:] {
		h = append(h, c.name)
	}
	return h
}

// CSVRow renders one sample. An absent channel is an EMPTY cell.
func CSVRow(s Sample) []string {
	cell := func(i int) string {
		c := csvColumns[i]
		if v, ok := s.value(c.ch); ok {
			return fmt.Sprintf(c.format, v)
		}
		return ""
	}
	row := []string{strconv.FormatInt(s.TimeMs, 10)}
	for i := 0; i < 4; i++ {
		row = append(row, cell(i))
	}
	at := ""
	if s.AtUnixMs != 0 {
		at = time.UnixMilli(s.AtUnixMs).UTC().Format("2006-01-02T15:04:05.000Z")
	}
	row = append(row, at)
	for i := 4; i < len(csvColumns); i++ {
		row = append(row, cell(i))
	}
	return row
}

// WriteCSV writes the sampled timeline for a bundle.
func WriteCSV(w io.Writer, samples []Sample) error {
	cw := csv.NewWriter(w)
	if err := cw.Write(CSVHeader()); err != nil {
		return fmt.Errorf("sensors: write csv header: %w", err)
	}
	for _, s := range samples {
		if err := cw.Write(CSVRow(s)); err != nil {
			return fmt.Errorf("sensors: write csv row: %w", err)
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return fmt.Errorf("sensors: flush csv: %w", err)
	}
	return nil
}

// MeanWall averages the wall-meter readings that were actually present.
func MeanWall(samples []Sample) float64 {
	sum, n := 0.0, 0
	for _, s := range samples {
		if v, ok := s.value(ChanWallPower); ok && v > 0 {
			sum += v
			n++
		}
	}
	if n == 0 {
		return 0
	}
	return sum / float64(n)
}
