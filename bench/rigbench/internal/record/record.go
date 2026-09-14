// Package record emits the canonical run record: one JSON document per run
// (including runs that never sealed a bundle) at
// <records>/<YYYY-MM-DD>/<device_id>/<run_id>.json, plus the run-set manifest
// that names a suite's full matrix and per-cell completion.
//
// A record is a DERIVED, flat view of a sealed bundle. It copies identity from
// the bundle (run_id, device_id, platform_id, bundle_hash) and never mints its
// own; it embeds metrics.json verbatim; and it adds only what the video
// pipeline consumers need and the bundle does not carry (device label, suite
// cell, telemetry summary, status). Bundles remain the evidence: nothing is
// indexed, scored or pushed from a record. A record with status != ok has no
// bundle and says so with null, never with zeros.
package record

import (
	"encoding/json"

	"github.com/bunnystrike/rigbench/internal/sensors"
)

// Schema is the record's own version tag.
const Schema = "rigbench.run-record/1"

// Status is the outcome of one matrix cell attempt.
type Status string

const (
	StatusOK      Status = "ok"      // a sealed, verified bundle exists
	StatusFailed  Status = "failed"  // attempted; no bundle (launch, result, or import failed)
	StatusSkipped Status = "skipped" // not attempted: not runnable on this machine/session
	StatusBlocked Status = "blocked" // not attempted by policy: compat-only title (tier C)
)

// Record is the canonical run record. Field order here IS the JSON field
// order, and maps marshal with sorted keys, so two records of the same cell
// diff to the values that legitimately moved.
type Record struct {
	Schema        string          `json:"schema"`
	RunID         string          `json:"run_id"`
	BundleHash    *string         `json:"bundle_hash"`
	BundleDir     *string         `json:"bundle_dir"`
	CapturedAt    string          `json:"captured_at"`
	Suite         *SuiteRef       `json:"suite"`
	Rigbench      Rigbench        `json:"rigbench"`
	Device        Device          `json:"device"`
	OS            OS              `json:"os"`
	Runtime       Runtime         `json:"runtime"`
	Title         Title           `json:"title"`
	Config        Config          `json:"config"`
	RunIndex      int             `json:"run_index"`
	Validity      Validity        `json:"validity"`
	Metrics       json.RawMessage `json:"metrics"`
	Telemetry     *Telemetry      `json:"telemetry"`
	Environment   Environment     `json:"environment"`
	Status        Status          `json:"status"`
	FailureReason *string         `json:"failure_reason"`
	FailureDetail *string         `json:"failure_detail"`
	Notes         string          `json:"notes"`
}

// SuiteRef names the suite and matrix cell a run belongs to.
type SuiteRef struct {
	ID      string `json:"id"`
	Version int    `json:"version"`
	RunSet  string `json:"runset_id"`
}

// Rigbench is the build that produced the run.
type Rigbench struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
}

// Device is the hardware, from device.Detect plus the registry entry.
type Device struct {
	ID              string   `json:"id"`
	Alias           *string  `json:"alias"`
	Label           *string  `json:"label"`
	Class           *string  `json:"class"`
	CPU             string   `json:"cpu"`
	CPULogicalCount int      `json:"cpu_logical_count"`
	GPUs            []string `json:"gpus"`
	RAMGB           int      `json:"ram_gb"`
	Board           string   `json:"board"`
	DisplayOut      *string  `json:"display_out"`
	// Storage is the OPERATOR'S claim, typed into ~/.rigbench/devices.json
	// ("512GB NVMe"). StorageBytes below is the MEASUREMENT. They sit side by
	// side deliberately: everything above Board is read off the machine and
	// everything from DisplayOut down was typed by a human, and until now
	// nothing on this struct said which was which - so anything comparing
	// Storage to a marketing spec was comparing a claim to itself.
	Storage *string `json:"storage"`
	// StorageBytes is the summed capacity of every fixed, physical block
	// device, in RAW BYTES with no unit opinion. A POINTER, so "not detected"
	// (no sys/block, a non-Linux importer, an older record) is never
	// indistinguishable from a machine with no disk.
	//
	// Consumers must convert using the unit the MARKETING uses, which for
	// storage is decimal GB: a drive sold as 512 GB holds 512,000,000,000
	// bytes, or 476.8 GiB. Comparing a GiB figure against a marketed 512 shows
	// a 35-unit shortfall that is purely a conversion done wrong. This differs
	// from RAM, which is marketed as GB and sold as GiB - the two fields do
	// NOT share a rule.
	// No omitempty, unlike StorageDevs: every other nullable field on this
	// struct (DisplayOut, Storage, MSRPUSD) serialises as an explicit null and
	// is required by the schema, so a reader can tell "measured nothing" from
	// "this rigbench did not know about the field". The manifest's AmbientC
	// needs the opposite treatment for hash stability; the record is not
	// hash-covered, so it follows its own siblings instead.
	StorageBytes *uint64         `json:"storage_bytes"`
	StorageDevs  []StorageDevice `json:"storage_devices,omitempty"`
	MSRPUSD      *float64        `json:"msrp_usd"`
}

// StorageDevice is one fixed block device behind StorageBytes, so a reader can
// see that a 1 TB total is two drives rather than one - which matters when it
// is compared against a single marketed figure.
type StorageDevice struct {
	Name  string `json:"name"`
	Bytes uint64 `json:"bytes"`
}

// OS is the software stack, from platform.Detect. platform_id is the
// comparability key; everything else is provenance.
type OS struct {
	PlatformID     string `json:"platform_id"`
	Name           string `json:"name"`
	Version        string `json:"version"`
	BuildID        string `json:"build_id"`
	Branch         string `json:"branch"`
	Kernel         string `json:"kernel"`
	GPUDriver      string `json:"gpu_driver"`
	GPUDriverInfo  string `json:"gpu_driver_info"`
	MesaVersion    string `json:"mesa_version"`
	Session        string `json:"session"`
	SteamPackaging string `json:"steam_packaging"`
}

// Runtime is the compatibility layer. Every field is nullable because every
// one has a real "not applicable / not detected" state.
type Runtime struct {
	Proton       *string `json:"proton"`
	ProtonSource *string `json:"proton_source"` // compatdata-version | operator
	DXVK         *string `json:"dxvk"`
	VKD3D        *string `json:"vkd3d"`
	NativeLinux  *bool   `json:"native_linux"`
}

// Title is the game and how it was captured.
type Title struct {
	ID            string  `json:"id"`
	AppID         *string `json:"appid"`
	Label         *string `json:"label"`
	BuildID       *string `json:"build_id"`
	BuildIDSource *string `json:"build_id_source"` // appmanifest | game-reported | operator
	Tier          *string `json:"tier"`
	Kind          *string `json:"kind"` // game_benchmark | standalone_benchmark | fixed_route
	CaptureSource string  `json:"capture_source"`
	CaptureTool   string  `json:"capture_tool"`
}

// Config is the suite cell plus the bundle's verbatim settings.
type Config struct {
	Preset   *string           `json:"preset"`
	Variant  *string           `json:"variant"`
	Settings map[string]string `json:"settings"`
	Scenario string            `json:"scenario"`
}

// Validity mirrors the manifest's comparability gates.
type Validity struct {
	Primed           bool   `json:"primed"`
	CacheWarmed      bool   `json:"cache_warmed"`
	ShaderCacheState string `json:"shader_cache_state"`
}

// Telemetry summarises power/thermal/fan over the run's window.
type Telemetry struct {
	Source      string        `json:"source"` // sampler | mangohud
	PowerSource string        `json:"power_source"`
	SampleCount int           `json:"sample_count"`
	GPUPowerW   *sensors.Stat `json:"gpu_power_w"`
	WallPowerW  *sensors.Stat `json:"wall_power_w"`
	GPUTempC    *sensors.Stat `json:"gpu_temp_c"`
	CPUTempC    *sensors.Stat `json:"cpu_temp_c"`
	GPUClockMHz *sensors.Stat `json:"gpu_clock_mhz"`
	GPUBusyPct  *sensors.Stat `json:"gpu_busy_pct"`
	FanRPM      *sensors.Stat `json:"fan_rpm"`
	GPUFanRPM   *sensors.Stat `json:"gpu_fan_rpm"`
	FanDBA      *sensors.Stat `json:"fan_dba"`
	TimelineCSV *string       `json:"timeline_csv"`
	Window      *Window       `json:"window"`
}

// Window is the wall-clock span a telemetry summary covers.
type Window struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// Environment holds the session's stated conditions.
type Environment struct {
	AmbientC *float64 `json:"ambient_c"`
}

func str(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
