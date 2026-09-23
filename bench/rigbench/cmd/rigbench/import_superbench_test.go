package main

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capture"
)

func superbenchFixturePath(t *testing.T) string {
	t.Helper()
	m, _ := filepath.Glob("../../internal/capture/testdata/superbench/superbench_*.csv")
	if len(m) != 1 {
		t.Fatalf("want exactly one superbench fixture, found %v", m)
	}
	return m[0]
}

func testSuperbenchImportOptions(t *testing.T, logPath string) importOptions {
	t.Helper()
	dir := t.TempDir()
	return importOptions{
		Format:        "superbench",
		LogPath:       logPath,
		Workload:      "superbench",
		Settings:      map[string]string{"resolution": "1x1", "preset": "ultra"}, // the meta's readback must win
		BuildID:       "operator-claim",                                          // self-reported build must win
		Pass:          1,
		DeviceID:      "dev-test",
		PlatformID:    "plat-test",
		StorageSource: "internal",
		BundleRoot:    filepath.Join(dir, "bundles"),
		StorePath:     filepath.Join(dir, "index.sqlite"),
	}
}

func TestDoImportSuperbenchSealsZones(t *testing.T) {
	path := superbenchFixturePath(t)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	run, err := capture.ParseSuperbench(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	o := testSuperbenchImportOptions(t, path)
	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatalf("doImport() = %v", err)
	}
	if m.CaptureSource != "benchmark" || m.CaptureTool != "superbench/"+run.Meta.BuildID {
		t.Errorf("capture_source %q capture_tool %q", m.CaptureSource, m.CaptureTool)
	}
	if m.SteamBuildID != run.Meta.BuildID {
		t.Errorf("steam_build_id %q, want the self-reported %q", m.SteamBuildID, run.Meta.BuildID)
	}
	if m.Settings["resolution"] != run.Meta.ResolutionApplied || m.Settings["preset"] != run.Meta.Preset {
		t.Errorf("settings %v, want the harness readback %s/%s", m.Settings, run.Meta.ResolutionApplied, run.Meta.Preset)
	}
	if m.SettingsHash != sha256Hex([]byte(run.MetaLine)) {
		t.Error("settings_hash is not the hash of the meta line (the harness's own readback)")
	}
	if len(mt.Zones) != len(run.Meta.Zones) || mt.Zones[0].Frames == 0 {
		t.Fatalf("metrics zones = %+v", mt.Zones)
	}
	sealed, err := os.ReadFile(filepath.Join(o.BundleRoot, m.RunID, "metrics.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(sealed), `"zones"`) {
		t.Error("sealed metrics.json has no zones - they must be covered by the bundle hash")
	}
}

func TestDoImportSuperbenchRefusesAMutatedFileWithNoBundle(t *testing.T) {
	raw, err := os.ReadFile(superbenchFixturePath(t))
	if err != nil {
		t.Fatal(err)
	}
	bad := regexp.MustCompile(`"vsync":\s*"disabled"`).ReplaceAllString(string(raw), `"vsync":"enabled"`)
	if bad == string(raw) {
		t.Fatal(`fixture meta lacks "vsync":"disabled" - check the fixture`)
	}
	path := filepath.Join(t.TempDir(), "superbench_20000101T000000Z.csv")
	if err := os.WriteFile(path, []byte(bad), 0o644); err != nil {
		t.Fatal(err)
	}
	o := testSuperbenchImportOptions(t, path)
	if _, _, err := doImport(fakeLinuxRoot(), o); err == nil {
		t.Fatal("doImport accepted a vsync-on superbench result")
	}
	if entries, _ := os.ReadDir(o.BundleRoot); len(entries) != 0 {
		t.Errorf("a refused import left %d bundle(s) behind", len(entries))
	}
}
