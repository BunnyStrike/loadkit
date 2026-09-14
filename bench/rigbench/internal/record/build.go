package record

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/registry"
	"github.com/bunnystrike/rigbench/internal/sensors"
	"github.com/bunnystrike/rigbench/internal/version"
)

// TitleFacts is what the suite and recipe know about a title that the
// manifest does not carry.
type TitleFacts struct {
	AppID string
	Label string
	Tier  string
	Kind  string
	// RunMode is the recipe platform's run_mode ("proton" | "native" | "").
	RunMode string
	// AppmanifestBuildID is the buildid read from Steam's appmanifest, "" when
	// it could not be read. Used to attribute the manifest's steam_build_id.
	AppmanifestBuildID string
}

// RuntimeFacts is the detected compatibility layer.
type RuntimeFacts struct {
	Proton       string // "" when not detected / native
	ProtonSource string // compatdata-version | operator | ""
}

// Inputs is everything Build needs. Manifest is nil for a run that never
// sealed; then RunID, CapturedAt, Workload, Settings and Scenario supply what
// the manifest would have.
type Inputs struct {
	Manifest    *bundle.Manifest
	MetricsJSON []byte         // metrics.json verbatim; nil when no bundle
	BundleDir   string         // as the record should cite it; "" when no bundle
	Trace       *capture.Trace // parsed frames, when the capture carries telemetry columns

	Device   device.Info
	Registry *registry.Device
	Platform platform.Info
	Runtime  RuntimeFacts
	Title    TitleFacts

	Suite    *SuiteRef
	Preset   string
	Variant  string
	RunIndex int

	Telemetry *Telemetry // sampler summary; wins over Trace-derived telemetry
	AmbientC  *float64

	// For a run without a manifest:
	RunID      string
	CapturedAt time.Time
	Workload   string
	Settings   map[string]string
	Scenario   string

	Status        Status
	FailureReason string
	FailureDetail string
	Notes         string
}

// Build assembles a record. It never errors on missing provenance - a field
// with no source is null - but it does refuse a record that names no run.
func Build(in Inputs) (Record, error) {
	r := Record{Schema: Schema, Status: in.Status}
	if r.Status == "" {
		if in.Manifest != nil {
			r.Status = StatusOK
		} else {
			r.Status = StatusFailed
		}
	}

	m := in.Manifest
	if m != nil {
		r.RunID = m.RunID
		r.BundleHash = str(m.BundleHash)
		r.BundleDir = str(in.BundleDir)
		r.CapturedAt = m.StartedAt
		r.Config.Settings = m.Settings
		r.Config.Scenario = m.Scenario
		r.RunIndex = m.Pass
		r.Validity = Validity{Primed: m.Primed, CacheWarmed: m.CacheWarmed, ShaderCacheState: m.ShaderCacheState}
		r.Title.ID = m.Workload
		r.Title.CaptureSource = m.CaptureSource
		r.Title.CaptureTool = m.CaptureTool
		r.Title.BuildID = str(m.SteamBuildID)
		r.Title.BuildIDSource = str(buildIDSource(*m, in.Title.AppmanifestBuildID))
		r.Notes = m.Notes
		r.Environment.AmbientC = m.AmbientC
		r.Rigbench = splitVersion(m.RigbenchVersion)
		if len(in.MetricsJSON) > 0 {
			r.Metrics = json.RawMessage(in.MetricsJSON)
		}
	} else {
		r.RunID = in.RunID
		r.CapturedAt = in.CapturedAt.UTC().Format(time.RFC3339)
		r.Config.Settings = in.Settings
		r.Config.Scenario = in.Scenario
		r.RunIndex = in.RunIndex
		r.Title.ID = in.Workload
		r.Notes = in.Notes
		r.Rigbench = splitVersion(version.Full())
	}
	if r.RunID == "" {
		return r, fmt.Errorf("record: a run needs a run_id (no manifest and Inputs.RunID empty)")
	}
	if r.Config.Settings == nil {
		r.Config.Settings = map[string]string{}
	}
	if in.AmbientC != nil {
		r.Environment.AmbientC = in.AmbientC
	}
	if in.Notes != "" && r.Notes == "" {
		r.Notes = in.Notes
	}
	if in.RunIndex != 0 && m == nil {
		r.RunIndex = in.RunIndex
	}

	r.Suite = in.Suite
	r.Config.Preset = str(in.Preset)
	r.Config.Variant = str(in.Variant)

	r.Device = buildDevice(in.Device, in.Registry)
	r.OS = buildOS(in.Platform)
	r.Runtime = buildRuntime(in.Runtime, in.Title.RunMode)

	r.Title.AppID = str(in.Title.AppID)
	r.Title.Label = str(in.Title.Label)
	r.Title.Tier = str(in.Title.Tier)
	r.Title.Kind = str(in.Title.Kind)

	switch {
	case in.Telemetry != nil:
		r.Telemetry = in.Telemetry
	case in.Trace != nil:
		r.Telemetry = TelemetryFromTrace(*in.Trace)
	}
	if r.Telemetry != nil && r.Telemetry.PowerSource == "" && m != nil {
		r.Telemetry.PowerSource = m.PowerSource
	}

	r.FailureReason = str(in.FailureReason)
	r.FailureDetail = str(in.FailureDetail)
	if r.Status == StatusOK && (r.BundleHash == nil || *r.BundleHash == "") {
		return r, fmt.Errorf("record %s: status ok requires a sealed bundle hash", r.RunID)
	}
	return r, nil
}

// buildIDSource attributes the manifest's steam_build_id. The appmanifest is
// what the suite runner stamps automatically; a Cyberpunk summary's
// gameVersion is the game's own report and always wins in import; anything
// else non-empty was typed by an operator.
func buildIDSource(m bundle.Manifest, appmanifest string) string {
	switch {
	case m.SteamBuildID == "":
		return ""
	case appmanifest != "" && m.SteamBuildID == appmanifest:
		return "appmanifest"
	case m.CaptureTool == "cyberpunk-benchmark":
		return "game-reported"
	default:
		return "operator"
	}
}

func splitVersion(full string) Rigbench {
	v, c, _ := strings.Cut(full, "+")
	return Rigbench{Version: v, Commit: c}
}

func buildDevice(d device.Info, reg *registry.Device) Device {
	out := Device{
		ID:              d.ID,
		CPU:             d.CPUModel,
		CPULogicalCount: d.CPULogicalCount,
		GPUs:            d.GPUs,
		RAMGB:           int((d.RAMBytes + (1 << 29)) / (1 << 30)), // nearest GiB
		Board:           strings.TrimSpace(d.SysVendor + " " + d.ProductName),
	}
	// Zero means "no sys/block was readable", not "this machine has no disk",
	// so it stays nil rather than becoming a 0 that looks like a measurement.
	if d.StorageBytes > 0 {
		b := d.StorageBytes
		out.StorageBytes = &b
		for _, sd := range d.StorageDevs {
			out.StorageDevs = append(out.StorageDevs, StorageDevice{Name: sd.Name, Bytes: sd.Bytes})
		}
	}
	if out.GPUs == nil {
		out.GPUs = []string{}
	}
	if out.Board == "" {
		out.Board = strings.TrimSpace(d.BoardVendor + " " + d.BoardName)
	}
	if reg != nil {
		out.Alias = str(reg.Alias)
		out.Label = reg.Label
		out.Class = reg.Class
		out.DisplayOut = reg.DisplayOut
		out.Storage = reg.Storage
		out.MSRPUSD = reg.MSRPUSD
	}
	return out
}

func buildOS(p platform.Info) OS {
	return OS{
		PlatformID:     p.ID,
		Name:           p.OS,
		Version:        p.SteamOSVersion,
		BuildID:        p.SteamOSBuildID,
		Branch:         p.SteamOSBranch,
		Kernel:         p.Kernel,
		GPUDriver:      p.GPUDriverName,
		GPUDriverInfo:  p.GPUDriverInfo,
		MesaVersion:    p.MesaVersion,
		Session:        p.Session,
		SteamPackaging: p.SteamPackaging,
	}
}

func buildRuntime(rt RuntimeFacts, runMode string) Runtime {
	var out Runtime
	switch runMode {
	case "native":
		t := true
		out.NativeLinux = &t
	case "proton":
		f := false
		out.NativeLinux = &f
	}
	if rt.Proton != "" {
		out.Proton = str(rt.Proton)
		out.ProtonSource = str(rt.ProtonSource)
	}
	return out
}

// TelemetryFromTrace summarises the per-frame telemetry columns a MangoHud
// capture carries (capture.Trace.Extra). Nil when the trace has none - a
// benchmark-writer CSV (Cyberpunk, Alien) has no power or thermal data and
// the record must say null rather than pretend.
func TelemetryFromTrace(tr capture.Trace) *Telemetry {
	if len(tr.Extra) == 0 {
		return nil
	}
	t := &Telemetry{Source: "mangohud"}
	pick := func(col string) *sensors.Stat { return sensors.SummarizeValues(tr.Extra[col]) }
	t.GPUPowerW = pick("gpu_power")
	t.GPUTempC = pick("gpu_temp")
	t.CPUTempC = pick("cpu_temp")
	t.GPUClockMHz = pick("gpu_core_clock")
	t.GPUBusyPct = pick("gpu_load")
	n := 0
	for _, v := range tr.Extra {
		if len(v) > n {
			n = len(v)
		}
	}
	t.SampleCount = n
	if t.GPUPowerW != nil {
		t.PowerSource = "gpu-only"
	} else {
		t.PowerSource = "none"
	}
	return t
}

// TelemetryFromSamples summarises a sampler timeline over a wall-clock window.
func TelemetryFromSamples(samples []sensors.Sample, from, to time.Time, powerSource, timelineCSV string) *Telemetry {
	sum := sensors.Summarize(samples, from.UnixMilli(), to.UnixMilli())
	if sum.SampleCount == 0 {
		return nil
	}
	return &Telemetry{
		Source:      "sampler",
		PowerSource: powerSource,
		SampleCount: sum.SampleCount,
		GPUPowerW:   sum.GPUPowerW,
		WallPowerW:  sum.WallPowerW,
		GPUTempC:    sum.GPUTempC,
		CPUTempC:    sum.CPUTempC,
		GPUClockMHz: sum.GPUClockMHz,
		GPUBusyPct:  sum.GPUBusyPct,
		FanRPM:      sum.FanRPM,
		GPUFanRPM:   sum.GPUFanRPM,
		TimelineCSV: str(timelineCSV),
		Window:      &Window{From: from.UTC().Format(time.RFC3339), To: to.UTC().Format(time.RFC3339)},
	}
}
