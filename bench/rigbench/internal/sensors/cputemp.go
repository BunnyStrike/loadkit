package sensors

import (
	"fmt"
	"io/fs"
)

// cpuTempDrivers are the hwmon `name` values that carry a CPU package
// temperature: k10temp (AMD, Tctl on temp1 - what the Steam Machine exposes,
// the findings log "Sensors (§H5)"), coretemp (Intel), zenpower (AMD alternative).
var cpuTempDrivers = []string{"k10temp", "zenpower", "coretemp"}

type cpuTemp struct {
	root fs.FS
	dir  string
}

// NewCPUTemp finds the CPU temperature hwmon node. Absence is an error so a
// caller can say "no CPU temperature on this machine" rather than log zeros.
func NewCPUTemp(root fs.FS) (Source, error) {
	dir, _, err := findHwmon(root, cpuTempDrivers)
	if err != nil {
		return nil, fmt.Errorf("sensors: cpu temperature: %w", err)
	}
	return cpuTemp{root: root, dir: dir}, nil
}

func (cpuTemp) Name() string { return "cputemp" }

func (c cpuTemp) Read() (Sample, error) {
	var s Sample
	if v, ok := readNum(c.root, c.dir+"/temp1_input"); ok {
		s.set(ChanCPUTemp, v/1000)
	}
	return s, nil
}
