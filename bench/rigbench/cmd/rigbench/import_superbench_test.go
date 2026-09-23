package main

import (
	"bytes"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/store"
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
	// F4 (final review): the build is part of the settings, so store.SettingsKey
	// puts different superbench builds in different comparable populations.
	if m.Settings["superbench_build"] != run.Meta.BuildID {
		t.Errorf("settings[superbench_build] = %q, want the self-reported build %q", m.Settings["superbench_build"], run.Meta.BuildID)
	}
	other := m
	other.Settings = map[string]string{}
	for k, v := range m.Settings {
		other.Settings[k] = v
	}
	other.Settings["superbench_build"] = "0000000"
	if k1, _ := store.SettingsKey(m); k1 == func() string { k2, _ := store.SettingsKey(other); return k2 }() {
		t.Error("two superbench builds share one settings key - they would pool into one aggregate")
	}
	if m.SettingsHash != sha256Hex([]byte(run.MetaLine)) {
		t.Error("settings_hash is not the hash of the meta line (the harness's own readback)")
	}
	if len(mt.Zones) != len(run.Meta.Zones) || mt.Zones[0].Frames == 0 {
		t.Fatalf("metrics zones = %+v", mt.Zones)
	}
	zoneFrames := 0
	for _, z := range mt.Zones {
		zoneFrames += z.Frames
	}
	if mt.FrameCount != zoneFrames {
		t.Errorf("headline frame_count = %d, want %d (zone frames only; transitions excluded)", mt.FrameCount, zoneFrames)
	}
	// Fix round 1 (Important finding): the frame-count checks above pass even
	// if HeadlineTrace silently corrupted the underlying frame data (as long
	// as the COUNT of kept frames is right), because zones are computed from
	// sb.Trace - the same backing array an in-place mutant could have
	// clobbered. Comparing each zone's own AvgFPS against the fixture's own
	// zone_summary (the harness's readback, already reconciled by
	// ParseSuperbench) catches that: a corrupted frame changes the recomputed
	// average, not just the count.
	summaryByID := make(map[string]float64, len(run.Meta.ZoneSummary))
	for _, s := range run.Meta.ZoneSummary {
		summaryByID[s.ID] = s.AvgFPS
	}
	for _, z := range mt.Zones {
		want, ok := summaryByID[z.ID]
		if !ok {
			t.Fatalf("metrics zone %q has no matching fixture zone_summary entry", z.ID)
		}
		if diff := math.Abs(z.AvgFPS-want) / want; diff > 0.005 {
			t.Errorf("zone %s AvgFPS = %.3f, want %.3f from the fixture's zone_summary (within 0.5%%)", z.ID, z.AvgFPS, want)
		}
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

// --- runImport CLI-level: --settings gate exemption ---
//
// superbench's meta line is the harness's own readback (like cyberpunk's
// --summary), so --settings must not be required for it - exactly the brief's
// Step 5 command, which omits --settings entirely. Every other format has no
// such readback and must keep requiring it; TestRunImportRequiresSettings
// (import_test.go) already covers the default (mangohud) case, so this only
// adds the superbench acceptance plus one more explicit non-exempt rejection
// for symmetry with the new exemption.

func TestRunImportSuperbenchMakesSettingsOptional(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", superbenchFixturePath(t), "--workload", "w", "--format", "superbench",
		"--device", "d", "--platform", "p",
		"--bundles", filepath.Join(dir, "bundles"), "--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 0 {
		t.Errorf("runImport() = %d, want 0 - superbench's meta line supplies its own settings, so --settings must not be required", code)
	}
}

func TestRunImportMangohudStillRequiresSettingsDespiteSuperbenchExemption(t *testing.T) {
	if code := runImport([]string{
		"--log", realGameLog, "--workload", "control", "--format", "mangohud",
		"--device", "d", "--platform", "p",
	}); code != 2 {
		t.Errorf("runImport() = %d, want 2 - mangohud has no self-reported settings readback, so --settings stays required", code)
	}
}

func TestSettingsSelfReported(t *testing.T) {
	cases := []struct {
		format, summaryPath string
		want                bool
	}{
		{"superbench", "", true},
		{"cyberpunk", "summary.json", true},
		{"cyberpunk", "", false},
		{"mangohud", "", false},
		{"alien-isolation", "", false},
		{"source-timedemo", "", false},
		{"metro-exodus", "", false},
		{"sottr", "", false},
	}
	for _, c := range cases {
		if got := settingsSelfReported(c.format, c.summaryPath); got != c.want {
			t.Errorf("settingsSelfReported(%q, %q) = %v, want %v", c.format, c.summaryPath, got, c.want)
		}
	}
}
