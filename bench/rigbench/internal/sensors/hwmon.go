package sensors

import (
	"fmt"
	"io/fs"
	"strconv"
	"strings"
)

// gpuDrivers are the hwmon `name` values that identify a GPU node.
var gpuDrivers = []string{"amdgpu", "nvidia", "i915", "xe"}

// hwmon reads the GPU's own hwmon node: power, temperature, shader clock, and
// (via the node's device symlink) the busy percentage.
type hwmon struct {
	root fs.FS
	dir  string
}

// NewHwmon finds the first GPU hwmon node under sys/class/hwmon.
func NewHwmon(root fs.FS) (Source, error) {
	dir, _, err := findHwmon(root, gpuDrivers)
	if err != nil {
		return nil, fmt.Errorf("sensors: %w", err)
	}
	return hwmon{root: root, dir: dir}, nil
}

func (hwmon) Name() string { return "hwmon" }

// Read marks each channel present only when its file exists and parses.
// power1_average is microwatts, temp1_input millidegrees, freq1_input hertz
// (confirmed against the device's DPM ceiling - the findings log), and
// gpu_busy_percent a bare integer.
func (h hwmon) Read() (Sample, error) {
	var s Sample
	if v, ok := readNum(h.root, h.dir+"/power1_average"); ok {
		s.set(ChanGPUPower, v/1e6)
	}
	if v, ok := readNum(h.root, h.dir+"/temp1_input"); ok {
		s.set(ChanGPUTemp, v/1000)
	}
	if v, ok := readNum(h.root, h.dir+"/freq1_input"); ok {
		s.set(ChanGPUClock, v/1e6)
	}
	if v, ok := readNum(h.root, h.dir+"/device/gpu_busy_percent"); ok {
		s.set(ChanGPUBusy, v)
	}
	return s, nil
}

// findHwmon returns the first hwmon dir whose `name` matches one of names.
func findHwmon(root fs.FS, names []string) (dir, name string, err error) {
	entries, err := fs.ReadDir(root, "sys/class/hwmon")
	if err != nil {
		return "", "", fmt.Errorf("no hwmon nodes: %w", err)
	}
	for _, e := range entries {
		d := "sys/class/hwmon/" + e.Name()
		b, err := fs.ReadFile(root, d+"/name")
		if err != nil {
			continue
		}
		n := strings.TrimSpace(string(b))
		for _, want := range names {
			if n == want {
				return d, n, nil
			}
		}
	}
	return "", "", fmt.Errorf("no hwmon node named any of %v", names)
}

func readNum(root fs.FS, file string) (float64, bool) {
	b, err := fs.ReadFile(root, file)
	if err != nil {
		return 0, false
	}
	v, err := strconv.ParseFloat(strings.TrimSpace(string(b)), 64)
	if err != nil {
		return 0, false
	}
	return v, true
}
