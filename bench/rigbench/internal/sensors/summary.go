package sensors

// Stat is the summary of one channel over a window.
type Stat struct {
	Avg  float64 `json:"avg"`
	Min  float64 `json:"min"`
	Peak float64 `json:"peak"`
	N    int     `json:"n"`
}

// Summary is the per-channel summary of a sample window. A channel that
// never reported inside the window is nil - the JSON consumer sees null, not
// a zero it might chart.
type Summary struct {
	SampleCount int   `json:"sample_count"`
	GPUPowerW   *Stat `json:"gpu_power_w"`
	GPUTempC    *Stat `json:"gpu_temp_c"`
	GPUClockMHz *Stat `json:"gpu_clock_mhz"`
	GPUBusyPct  *Stat `json:"gpu_busy_pct"`
	CPUTempC    *Stat `json:"cpu_temp_c"`
	FanRPM      *Stat `json:"fan_rpm"`
	GPUFanRPM   *Stat `json:"gpu_fan_rpm"`
	WallPowerW  *Stat `json:"wall_power_w"`
}

// Summarize reduces the samples whose AtUnixMs lies in [fromUnixMs,
// toUnixMs] (inclusive). A toUnixMs of 0 means "no upper bound".
func Summarize(samples []Sample, fromUnixMs, toUnixMs int64) Summary {
	var sum Summary
	acc := make([]*Stat, chanCount)
	for _, s := range samples {
		if s.AtUnixMs < fromUnixMs || (toUnixMs != 0 && s.AtUnixMs > toUnixMs) {
			continue
		}
		sum.SampleCount++
		for ch := Channel(0); ch < chanCount; ch++ {
			v, ok := s.value(ch)
			if !ok {
				continue
			}
			st := acc[ch]
			if st == nil {
				st = &Stat{Min: v, Peak: v}
				acc[ch] = st
			}
			st.N++
			st.Avg += v
			if v < st.Min {
				st.Min = v
			}
			if v > st.Peak {
				st.Peak = v
			}
		}
	}
	for _, st := range acc {
		if st != nil && st.N > 0 {
			st.Avg /= float64(st.N)
		}
	}
	sum.GPUPowerW = acc[ChanGPUPower]
	sum.GPUTempC = acc[ChanGPUTemp]
	sum.GPUClockMHz = acc[ChanGPUClock]
	sum.GPUBusyPct = acc[ChanGPUBusy]
	sum.CPUTempC = acc[ChanCPUTemp]
	sum.FanRPM = acc[ChanFan]
	sum.GPUFanRPM = acc[ChanGPUFan]
	sum.WallPowerW = acc[ChanWallPower]
	return sum
}

// SummarizeValues reduces a plain series (e.g. a MangoHud column). NaN and
// the sentinel value 0 are NOT skipped here: a caller that knows its source
// writes 0 for "unknown" (MangoHud's cpu_power on this box) must filter first.
func SummarizeValues(vals []float64) *Stat {
	var st *Stat
	for _, v := range vals {
		if v != v { // NaN: unparseable cell
			continue
		}
		if st == nil {
			st = &Stat{Min: v, Peak: v}
		}
		st.N++
		st.Avg += v
		if v < st.Min {
			st.Min = v
		}
		if v > st.Peak {
			st.Peak = v
		}
	}
	if st != nil {
		st.Avg /= float64(st.N)
	}
	return st
}
