// Package registry reads the operator's device registry, ~/.rigbench/devices.json,
// written by `scripts/rig link`. The registry is the operator's setup, not
// part of the project, and bundles never depend on it - it exists so a run
// record can carry a human label ("Valve Steam Machine"), a class, and the
// catalogue facts the video pipeline wants (display output, storage, MSRP)
// without anyone typing them per run. The operator adds those keys to a
// device's entry ONCE; a key that is absent stays null in every record.
package registry

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// Device is one registry entry. The first block is what `rig link` writes;
// the second is optional operator-maintained catalogue data.
type Device struct {
	Alias      string `json:"alias"`
	Host       string `json:"host,omitempty"`
	User       string `json:"user,omitempty"`
	DeviceID   string `json:"device_id"`
	PlatformID string `json:"platform_id,omitempty"`

	Label      *string  `json:"label,omitempty"`       // "Valve Steam Machine"
	Class      *string  `json:"class,omitempty"`       // console-like | handheld | sff | desktop | laptop
	DisplayOut *string  `json:"display_out,omitempty"` // "HDMI 2.0"
	Storage    *string  `json:"storage,omitempty"`     // "512GB NVMe"
	MSRPUSD    *float64 `json:"msrp_usd,omitempty"`
}

// Registry is the parsed devices.json.
type Registry struct {
	Devices []Device `json:"devices"`
}

// DefaultPath is where `rig link` writes the registry.
func DefaultPath() string {
	if d := os.Getenv("RIG_REGISTRY_DIR"); d != "" {
		return filepath.Join(d, "devices.json")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".rigbench", "devices.json")
}

// Load reads the registry. A missing file is NOT an error - a machine that
// was never linked simply has no labels - and yields an empty registry.
func Load(path string) (Registry, error) {
	var r Registry
	if path == "" {
		return r, nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return r, nil
		}
		return r, fmt.Errorf("registry: read %s: %w", path, err)
	}
	if err := json.Unmarshal(b, &r); err != nil {
		return r, fmt.Errorf("registry: parse %s: %w", path, err)
	}
	return r, nil
}

// ByDeviceID returns the entry for a hardware fingerprint, or nil.
func (r Registry) ByDeviceID(id string) *Device {
	for i := range r.Devices {
		if r.Devices[i].DeviceID == id {
			return &r.Devices[i]
		}
	}
	return nil
}

// ByAlias returns the entry for an alias, or nil.
func (r Registry) ByAlias(alias string) *Device {
	for i := range r.Devices {
		if r.Devices[i].Alias == alias {
			return &r.Devices[i]
		}
	}
	return nil
}
