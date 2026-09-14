package record

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/registry"
	"github.com/bunnystrike/rigbench/internal/schema"
)

const fixtureRoot = "../../testdata/sysfs/steam-machine"

// realDeviceAndPlatform detects off the committed Steam Machine sysfs snapshot
// so the record carries the real fingerprint and OS facts, not stubs.
func realDeviceAndPlatform(t *testing.T) (device.Info, platform.Info) {
	t.Helper()
	root := os.DirFS(fixtureRoot)
	dev, err := device.Detect(root)
	if err != nil {
		t.Skipf("fixture root unavailable: %v", err)
	}
	plat, _ := platform.Detect(root)
	return dev, plat
}

// sealRealMangoHudBundle imports the real Control DX12 game-mode capture into
// a sealed bundle under dir, the way `rigbench import --format mangohud`
// does, and returns what FromBundleDir reads back.
func sealRealMangoHudBundle(t *testing.T, dir string, dev device.Info, plat platform.Info, ambient *float64) BundleFacts {
	t.Helper()
	raw, err := os.ReadFile("../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv")
	if err != nil {
		t.Skip("real capture fixture not present")
	}
	tr, err := capture.NewMangoHud().Parse(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	mt := metrics.Compute(tr)
	w, err := bundle.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("frames.csv", bytes.NewReader(raw)); err != nil {
		t.Fatal(err)
	}
	mj, _ := json.Marshal(mt)
	if err := w.Add("metrics.json", bytes.NewReader(mj)); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(bundle.Manifest{
		RunID: "import-" + dev.ID + "-" + plat.ID + "-control-p1-deadbeef0000", DeviceID: dev.ID, PlatformID: plat.ID,
		Workload: "control", Pass: 1, Scenario: "manual-route",
		Settings: map[string]string{"resolution": "3840x2160", "preset": "high"},
		Primed:   false, CacheWarmed: true, ShaderCacheState: "warmed",
		CaptureTool: "mangohud", CaptureSource: "imported", PowerSource: "none", StorageSource: "internal",
		SteamBuildID: "12345", StartedAt: "2026-09-05T19:04:11Z", AmbientC: ambient,
	})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
	facts, err := FromBundleDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	return facts
}

func TestOKRecordFromRealBundleValidatesAndCarriesTelemetry(t *testing.T) {
	dev, plat := realDeviceAndPlatform(t)
	ambient := 22.0
	bdir := filepath.Join(t.TempDir(), "bundles", "b1")
	facts := sealRealMangoHudBundle(t, bdir, dev, plat, &ambient)

	label := "Valve Steam Machine"
	class := "console-like"
	r, err := Build(Inputs{
		Manifest: &facts.Manifest, MetricsJSON: facts.MetricsJSON, BundleDir: "bundles/b1", Trace: facts.Trace,
		Device: dev, Registry: &registry.Device{Alias: "steammachine", DeviceID: dev.ID, Label: &label, Class: &class},
		Platform: plat,
		Runtime:  RuntimeFacts{Proton: "proton-9.0-4", ProtonSource: "compatdata-version"},
		Title:    TitleFacts{AppID: "870780", Label: "Control", Tier: "B", Kind: "fixed_route", RunMode: "proton", AppmanifestBuildID: "12345"},
		Suite:    &SuiteRef{ID: "demo", Version: 1, RunSet: "demo-v1-20260905T190000Z"}, Preset: "couch-4k", Variant: "default",
	})
	if err != nil {
		t.Fatal(err)
	}
	if r.Status != StatusOK || r.BundleHash == nil || *r.BundleHash != facts.Manifest.BundleHash {
		t.Fatalf("status/hash wrong: %s %v", r.Status, r.BundleHash)
	}
	if r.Device.ID != dev.ID || r.OS.PlatformID != plat.ID {
		t.Fatalf("identity must be the bundle's: %s/%s", r.Device.ID, r.OS.PlatformID)
	}
	if r.Device.ID != "dd2893b5b4d4b3b8" {
		t.Fatalf("fixture device id = %s, want the Steam Machine's dd2893b5b4d4b3b8", r.Device.ID)
	}
	if r.OS.Name != "steamos" || r.OS.Version != "3.8.16" || r.OS.BuildID != "20260716.1" || r.OS.Kernel == "" {
		t.Fatalf("os block = %+v", r.OS)
	}
	if r.Device.Label == nil || *r.Device.Label != label || r.Device.Alias == nil || *r.Device.Alias != "steammachine" {
		t.Fatalf("registry facts missing: %+v", r.Device)
	}
	if r.Device.RAMGB != 15 && r.Device.RAMGB != 16 {
		t.Fatalf("ram_gb = %d (fixture is ~15.2 GiB)", r.Device.RAMGB)
	}
	if r.Runtime.Proton == nil || *r.Runtime.Proton != "proton-9.0-4" || r.Runtime.NativeLinux == nil || *r.Runtime.NativeLinux {
		t.Fatalf("runtime = %+v", r.Runtime)
	}
	if r.Runtime.DXVK != nil || r.Runtime.VKD3D != nil {
		t.Fatal("dxvk/vkd3d have no source in Phase 1 and must be null")
	}
	if r.Title.BuildID == nil || *r.Title.BuildID != "12345" || r.Title.BuildIDSource == nil || *r.Title.BuildIDSource != "appmanifest" {
		t.Fatalf("build id attribution = %v / %v", r.Title.BuildID, r.Title.BuildIDSource)
	}
	if r.Environment.AmbientC == nil || *r.Environment.AmbientC != 22 {
		t.Fatalf("ambient from the manifest lost: %v", r.Environment.AmbientC)
	}
	if r.Telemetry == nil || r.Telemetry.Source != "mangohud" || r.Telemetry.GPUTempC == nil || r.Telemetry.CPUTempC == nil {
		t.Fatalf("telemetry from MangoHud columns missing: %+v", r.Telemetry)
	}
	if r.Telemetry.FanDBA != nil || r.Telemetry.FanRPM != nil {
		t.Fatal("MangoHud carries no fan or noise data; those must be null")
	}
	var mm map[string]any
	if err := json.Unmarshal(r.Metrics, &mm); err != nil || mm["fps_avg"] == nil {
		t.Fatalf("metrics must be metrics.json verbatim with rigbench names: %v %s", err, r.Metrics)
	}
	if _, has := mm["avg_fps"]; has {
		t.Fatal("the spec's avg_fps must NOT appear - rigbench's closed contract wins")
	}

	out, err := Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateRecord(out); err != nil {
		t.Fatalf("record fails its own schema: %v\n%s", err, out)
	}
	if !bytes.HasSuffix(out, []byte("\n")) {
		t.Fatal("record must end in a newline")
	}
	// Byte-identical on a second build: the diff-cleanly property.
	r2, _ := Build(Inputs{
		Manifest: &facts.Manifest, MetricsJSON: facts.MetricsJSON, BundleDir: "bundles/b1", Trace: facts.Trace,
		Device: dev, Registry: &registry.Device{Alias: "steammachine", DeviceID: dev.ID, Label: &label, Class: &class},
		Platform: plat, Runtime: RuntimeFacts{Proton: "proton-9.0-4", ProtonSource: "compatdata-version"},
		Title: TitleFacts{AppID: "870780", Label: "Control", Tier: "B", Kind: "fixed_route", RunMode: "proton", AppmanifestBuildID: "12345"},
		Suite: &SuiteRef{ID: "demo", Version: 1, RunSet: "demo-v1-20260905T190000Z"}, Preset: "couch-4k", Variant: "default",
	})
	out2, _ := Marshal(r2)
	if !bytes.Equal(out, out2) {
		t.Fatal("two builds of the same inputs must be byte-identical")
	}

	root := t.TempDir()
	p, err := Write(root, r)
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(root, "2026-09-05", dev.ID, r.RunID+".json")
	if p != want {
		t.Fatalf("path = %s, want %s", p, want)
	}
	back, err := Read(p)
	if err != nil || back.RunID != r.RunID {
		t.Fatalf("read back: %v %+v", err, back.RunID)
	}
}

func TestFailedRecordCarriesFullMetadataAndNulls(t *testing.T) {
	dev, plat := realDeviceAndPlatform(t)
	r, err := Build(Inputs{
		Device: dev, Platform: plat,
		Runtime: RuntimeFacts{Proton: "proton-9.0-4", ProtonSource: "compatdata-version"},
		Title:   TitleFacts{AppID: "1817070", Label: "Spider-Man Remastered", Tier: "B", Kind: "fixed_route", RunMode: "proton"},
		Suite:   &SuiteRef{ID: "demo", Version: 1, RunSet: "demo-v1-20260905T190000Z"}, Preset: "couch-1440", Variant: "default",
		RunID: "demo-v1-20260905T190000Z-spider-man-remastered-couch-1440-default-p2", CapturedAt: time.Date(2026, 9, 5, 19, 10, 0, 0, time.UTC),
		Workload: "spider-man-remastered", Settings: map[string]string{"preset": "high"}, RunIndex: 2,
		Status: StatusFailed, FailureReason: "no_result", FailureDetail: "pass 2: find MangoHud log: no MangoHud log at/after this run's launch",
	})
	if err != nil {
		t.Fatal(err)
	}
	if r.Status != StatusFailed || r.BundleHash != nil || r.BundleDir != nil || r.Metrics != nil || r.Telemetry != nil {
		t.Fatalf("failed record must have null bundle/metrics/telemetry: %+v", r)
	}
	if r.Device.ID != dev.ID || r.OS.PlatformID != plat.ID || r.OS.Name != "steamos" || r.Runtime.Proton == nil || r.Title.AppID == nil {
		t.Fatalf("failed record lost device/os/runtime/title metadata: %+v %+v %+v", r.Device, r.OS, r.Runtime)
	}
	if r.RunIndex != 2 || r.FailureReason == nil || *r.FailureReason != "no_result" || r.FailureDetail == nil {
		t.Fatalf("failure fields: %+v", r)
	}
	if r.Config.Preset == nil || *r.Config.Preset != "couch-1440" {
		t.Fatalf("cell coordinates missing: %+v", r.Config)
	}
	out, _ := Marshal(r)
	if err := schema.ValidateRecord(out); err != nil {
		t.Fatalf("failed record fails schema: %v\n%s", err, out)
	}
	if !strings.Contains(string(out), `"bundle_hash": null`) || !strings.Contains(string(out), `"metrics": null`) {
		t.Fatalf("nulls must be explicit keys, not omitted:\n%s", out)
	}
	p, err := Write(t.TempDir(), r)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(p, filepath.Join("2026-09-05", dev.ID)) {
		t.Fatalf("path = %s", p)
	}
}

func TestBuildRefusesOKWithoutHashAndAnonymousRuns(t *testing.T) {
	dev, plat := realDeviceAndPlatform(t)
	if _, err := Build(Inputs{Device: dev, Platform: plat, Status: StatusOK, RunID: "x", CapturedAt: time.Now()}); err == nil {
		t.Fatal("status ok without a bundle hash must be refused")
	}
	if _, err := Build(Inputs{Device: dev, Platform: plat, Status: StatusFailed}); err == nil {
		t.Fatal("a record with no run_id must be refused")
	}
}

func TestBuildIDSourceAttribution(t *testing.T) {
	cases := []struct {
		m    bundle.Manifest
		appm string
		want string
	}{
		{bundle.Manifest{SteamBuildID: ""}, "1", ""},
		{bundle.Manifest{SteamBuildID: "1"}, "1", "appmanifest"},
		{bundle.Manifest{SteamBuildID: "2.31", CaptureTool: "cyberpunk-benchmark"}, "999", "game-reported"},
		{bundle.Manifest{SteamBuildID: "7", CaptureTool: "mangohud"}, "", "operator"},
	}
	for _, c := range cases {
		if got := buildIDSource(c.m, c.appm); got != c.want {
			t.Errorf("buildIDSource(%q, %q) = %q, want %q", c.m.SteamBuildID, c.appm, got, c.want)
		}
	}
}

func TestTelemetryFromTraceNilWithoutColumns(t *testing.T) {
	if TelemetryFromTrace(capture.Trace{}) != nil {
		t.Fatal("a trace with no telemetry columns must yield nil telemetry")
	}
}

func TestPathUndatedWhenCapturedAtUnparseable(t *testing.T) {
	r := Record{RunID: "r", CapturedAt: "garbage", Device: Device{ID: "d"}}
	if got := Path("root", r); got != filepath.Join("root", "undated", "d", "r.json") {
		t.Fatalf("path = %s", got)
	}
}
