package sensors

import (
	"bytes"
	"strings"
	"testing"
	"testing/fstest"
)

func steamMachineHwmon() fstest.MapFS {
	// Mirrors the findings log "Sensors (§H5)": the real Device A hwmon layout.
	return fstest.MapFS{
		"sys/class/hwmon/hwmon1/name":                    &fstest.MapFile{Data: []byte("steamdeck_hwmon\n")},
		"sys/class/hwmon/hwmon1/fan1_input":              &fstest.MapFile{Data: []byte("2310\n")},
		"sys/class/hwmon/hwmon3/name":                    &fstest.MapFile{Data: []byte("k10temp\n")},
		"sys/class/hwmon/hwmon3/temp1_input":             &fstest.MapFile{Data: []byte("72375\n")},
		"sys/class/hwmon/hwmon5/name":                    &fstest.MapFile{Data: []byte("amdgpu\n")},
		"sys/class/hwmon/hwmon5/fan1_input":              &fstest.MapFile{Data: []byte("1800\n")},
		"sys/class/hwmon/hwmon5/power1_average":          &fstest.MapFile{Data: []byte("84000000\n")},
		"sys/class/hwmon/hwmon5/temp1_input":             &fstest.MapFile{Data: []byte("66000\n")},
		"sys/class/hwmon/hwmon5/freq1_input":             &fstest.MapFile{Data: []byte("2105000000\n")},
		"sys/class/hwmon/hwmon5/device/gpu_busy_percent": &fstest.MapFile{Data: []byte("97\n")},
	}
}

func TestCPUTempReadsK10temp(t *testing.T) {
	src, err := NewCPUTemp(steamMachineHwmon())
	if err != nil {
		t.Fatal(err)
	}
	s, err := src.Read()
	if err != nil {
		t.Fatal(err)
	}
	if s.CPUTempC < 72.3 || s.CPUTempC > 72.4 {
		t.Fatalf("CPUTempC = %v, want 72.375", s.CPUTempC)
	}
	if !s.Has(ChanCPUTemp) {
		t.Fatal("CPU temp channel should be marked present")
	}
	if src.Name() != "cputemp" {
		t.Fatalf("Name() = %q", src.Name())
	}
}

func TestCPUTempAbsentIsAnError(t *testing.T) {
	root := fstest.MapFS{"sys/class/hwmon/hwmon0/name": &fstest.MapFile{Data: []byte("amdgpu\n")}}
	if _, err := NewCPUTemp(root); err == nil {
		t.Fatal("want an error when no CPU temperature node exists")
	}
}

func TestFansSystemAndGPU(t *testing.T) {
	src, err := NewFans(steamMachineHwmon())
	if err != nil {
		t.Fatal(err)
	}
	s, err := src.Read()
	if err != nil {
		t.Fatal(err)
	}
	if s.FanRPM != 2310 {
		t.Errorf("FanRPM (system fan, steamdeck_hwmon) = %v, want 2310", s.FanRPM)
	}
	if s.GPUFanRPM != 1800 {
		t.Errorf("GPUFanRPM (amdgpu fan1_input) = %v, want 1800", s.GPUFanRPM)
	}
}

func TestHwmonReadsGPUBusy(t *testing.T) {
	src, err := NewHwmon(steamMachineHwmon())
	if err != nil {
		t.Fatal(err)
	}
	s, err := src.Read()
	if err != nil {
		t.Fatal(err)
	}
	if s.GPUBusyPct != 97 {
		t.Fatalf("GPUBusyPct = %v, want 97", s.GPUBusyPct)
	}
	if !s.Has(ChanGPUBusy) || !s.Has(ChanGPUPower) || !s.Has(ChanGPUTemp) || !s.Has(ChanGPUClock) {
		t.Fatalf("channels not all marked present: %v", s.Present)
	}
}

func TestHwmonMissingFileIsAbsentNotZero(t *testing.T) {
	root := fstest.MapFS{
		"sys/class/hwmon/hwmon0/name":        &fstest.MapFile{Data: []byte("amdgpu\n")},
		"sys/class/hwmon/hwmon0/temp1_input": &fstest.MapFile{Data: []byte("50000\n")},
	}
	src, _ := NewHwmon(root)
	s, _ := src.Read()
	if s.Has(ChanGPUPower) {
		t.Fatal("power1_average is missing; the power channel must be ABSENT, not a 0 W reading")
	}
	if !s.Has(ChanGPUTemp) {
		t.Fatal("temp1_input exists; the temp channel must be present")
	}
}

func TestWriteCSVHeaderCarriesEveryChannel(t *testing.T) {
	var buf bytes.Buffer
	s := Sample{TimeMs: 1000, AtUnixMs: 1757100000000, GPUPowerW: 84, GPUTempC: 66}
	s.mark(ChanGPUPower, ChanGPUTemp)
	if err := WriteCSV(&buf, []Sample{s}); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	wantHeader := "time_ms,gpu_power_w,gpu_temp_c,gpu_clock_mhz,wall_power_w,at,gpu_busy_pct,cpu_temp_c,fan_rpm,gpu_fan_rpm"
	if lines[0] != wantHeader {
		t.Fatalf("header = %q\nwant     %q", lines[0], wantHeader)
	}
	// Absent channels are EMPTY cells, never 0 - a chart must not draw a
	// 0 MHz clock or 0 rpm fan that was never measured.
	f := strings.Split(lines[1], ",")
	if len(f) != 10 {
		t.Fatalf("row has %d fields, want 10: %q", len(f), lines[1])
	}
	if f[0] != "1000" || f[1] != "84.00" || f[2] != "66.00" {
		t.Fatalf("row = %q", lines[1])
	}
	if !strings.HasPrefix(f[5], "2025-09-05T") {
		t.Fatalf("row should carry an RFC3339 wall-clock stamp in the at column: %q", f[5])
	}
	for _, i := range []int{3, 4, 6, 7, 8, 9} {
		if f[i] != "" {
			t.Fatalf("absent channel column %d must be empty, got %q (row %q)", i, f[i], lines[1])
		}
	}
}

func TestSummarizeWindowAndAbsence(t *testing.T) {
	mk := func(at int64, gpuW, cpuC float64, chans ...Channel) Sample {
		s := Sample{AtUnixMs: at, GPUPowerW: gpuW, CPUTempC: cpuC}
		s.mark(chans...)
		return s
	}
	samples := []Sample{
		mk(1000, 10, 50, ChanGPUPower, ChanCPUTemp),
		mk(2000, 20, 60, ChanGPUPower, ChanCPUTemp),
		mk(3000, 30, 70, ChanGPUPower, ChanCPUTemp),
		mk(4000, 90, 99, ChanGPUPower, ChanCPUTemp), // outside the window
	}
	sum := Summarize(samples, 1000, 3000)
	if sum.SampleCount != 3 {
		t.Fatalf("SampleCount = %d, want 3", sum.SampleCount)
	}
	if sum.GPUPowerW == nil || sum.GPUPowerW.Avg != 20 || sum.GPUPowerW.Peak != 30 {
		t.Fatalf("GPUPowerW = %+v, want avg 20 peak 30", sum.GPUPowerW)
	}
	if sum.CPUTempC == nil || sum.CPUTempC.Avg != 60 || sum.CPUTempC.Peak != 70 {
		t.Fatalf("CPUTempC = %+v", sum.CPUTempC)
	}
	if sum.FanRPM != nil || sum.WallPowerW != nil || sum.GPUTempC != nil {
		t.Fatalf("channels that never reported must be nil, got fan=%v wall=%v gputemp=%v", sum.FanRPM, sum.WallPowerW, sum.GPUTempC)
	}
	// Zero-length window and no samples: an honest empty summary, not a
	// fabricated 0.
	empty := Summarize(samples, 9000, 9999)
	if empty.SampleCount != 0 || empty.GPUPowerW != nil {
		t.Fatalf("empty window should have no channels: %+v", empty)
	}
}

func TestSamplerMergesPresenceAcrossSources(t *testing.T) {
	// Two sources, each reporting a different channel; the merged sample
	// must carry both channels' presence and a wall-clock stamp.
	root := steamMachineHwmon()
	gpu, _ := NewHwmon(root)
	cpu, _ := NewCPUTemp(root)
	merged := Merge([]Source{gpu, cpu})
	if !merged.Has(ChanGPUPower) || !merged.Has(ChanCPUTemp) {
		t.Fatalf("merged sample lost a channel: %v", merged.Present)
	}
	if merged.AtUnixMs == 0 {
		t.Fatal("merged sample must be wall-clock stamped")
	}
}
