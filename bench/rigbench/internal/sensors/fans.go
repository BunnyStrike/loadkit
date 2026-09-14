package sensors

import (
	"fmt"
	"io/fs"
	"strings"
)

// fans reads tachometers: the SYSTEM fan (the first non-GPU hwmon node with a
// fan1_input - steamdeck_hwmon on Valve hardware) as FanRPM, and the GPU
// node's own fan1_input as GPUFanRPM. Fan speed is the closest thing to an
// acoustic signal the box can report without a meter; the soak timeline
// charts it against temperature to find where the fan ramps.
type fans struct {
	root      fs.FS
	systemDir string // "" when no non-GPU fan exists
	gpuDir    string // "" when the GPU node has no tachometer
}

// NewFans locates the tachometers. It is an error only when NEITHER exists.
func NewFans(root fs.FS) (Source, error) {
	entries, err := fs.ReadDir(root, "sys/class/hwmon")
	if err != nil {
		return nil, fmt.Errorf("sensors: fans: no hwmon nodes: %w", err)
	}
	var f fans
	f.root = root
	for _, e := range entries {
		dir := "sys/class/hwmon/" + e.Name()
		if _, err := fs.Stat(root, dir+"/fan1_input"); err != nil {
			continue
		}
		b, err := fs.ReadFile(root, dir+"/name")
		if err != nil {
			continue
		}
		name := strings.TrimSpace(string(b))
		if isGPUDriver(name) {
			if f.gpuDir == "" {
				f.gpuDir = dir
			}
		} else if f.systemDir == "" {
			f.systemDir = dir
		}
	}
	if f.systemDir == "" && f.gpuDir == "" {
		return nil, fmt.Errorf("sensors: fans: no hwmon node exposes fan1_input")
	}
	return f, nil
}

func isGPUDriver(name string) bool {
	for _, d := range gpuDrivers {
		if name == d {
			return true
		}
	}
	return false
}

func (fans) Name() string { return "fans" }

func (f fans) Read() (Sample, error) {
	var s Sample
	if f.systemDir != "" {
		if v, ok := readNum(f.root, f.systemDir+"/fan1_input"); ok {
			s.set(ChanFan, v)
		}
	}
	if f.gpuDir != "" {
		if v, ok := readNum(f.root, f.gpuDir+"/fan1_input"); ok {
			s.set(ChanGPUFan, v)
		}
	}
	return s, nil
}
