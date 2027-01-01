package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/schema"
	"github.com/bunnystrike/rigbench/internal/store"
)

const realGameLog = "../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv"
const realDesktopLog = "../../testdata/mangohud-game/steamos-navi33-control-dx12-1.csv"

const (
	realCyberpunkFrames  = "../../testdata/cyberpunk-benchmark/steammachine-rtlow-1440p-frames.csv"
	realCyberpunkSummary = "../../testdata/cyberpunk-benchmark/steammachine-rtlow-1440p-summary.json"
)

// --- parseSettings ---

func TestParseSettingsValidPairs(t *testing.T) {
	got, err := parseSettings("resolution=1920x1080,preset=high,upscaler=off")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"resolution": "1920x1080", "preset": "high", "upscaler": "off"}
	if len(got) != len(want) {
		t.Fatalf("parseSettings() = %v, want %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("parseSettings()[%q] = %q, want %q", k, got[k], v)
		}
	}
}

func TestParseSettingsMalformedPairIsRejected(t *testing.T) {
	if _, err := parseSettings("resolution=1920x1080,badpair"); err == nil {
		t.Fatal("parseSettings() = nil for a pair with no '=' - a malformed pair must never be silently dropped")
	}
}

func TestParseSettingsEmptyValueIsRejected(t *testing.T) {
	if _, err := parseSettings("resolution="); err == nil {
		t.Fatal("parseSettings() = nil for an empty value - a setting that claims nothing should not be recorded")
	}
}

func TestParseSettingsDuplicateKeyIsRejected(t *testing.T) {
	if _, err := parseSettings("preset=high,preset=low"); err == nil {
		t.Fatal("parseSettings() = nil for a duplicate key - which value is real is ambiguous and must not be silently resolved by last-wins")
	}
}

func TestParseSettingsEmptyKeyIsRejected(t *testing.T) {
	if _, err := parseSettings("=high"); err == nil {
		t.Fatal("parseSettings() = nil for an empty key")
	}
}

func TestParseSettingsTrailingCommaIsRejected(t *testing.T) {
	if _, err := parseSettings("preset=high,"); err == nil {
		t.Fatal("parseSettings() = nil for a trailing comma (empty trailing pair)")
	}
}

// --- resolveDeviceID / resolvePlatformID ---

// fakeLinuxRoot is enough for device.Detect and platform.Detect to succeed -
// modeled on internal/device/fingerprint_test.go's fakeRoot and
// internal/platform/detect_test.go's fixtures.
func fakeLinuxRoot() fstest.MapFS {
	return fstest.MapFS{
		"proc/cpuinfo": &fstest.MapFile{Data: []byte(
			"processor\t: 0\nmodel name\t: AMD Ryzen 7 7800X3D 8-Core Processor\n")},
		"proc/meminfo":                            &fstest.MapFile{Data: []byte("MemTotal:       32768000 kB\n")},
		"sys/class/dmi/id/board_vendor":           &fstest.MapFile{Data: []byte("ASRock\n")},
		"sys/class/dmi/id/board_name":             &fstest.MapFile{Data: []byte("B650I\n")},
		"sys/bus/pci/devices/0000:03:00.0/class":  &fstest.MapFile{Data: []byte("0x030000\n")},
		"sys/bus/pci/devices/0000:03:00.0/vendor": &fstest.MapFile{Data: []byte("0x1002\n")},
		"sys/bus/pci/devices/0000:03:00.0/device": &fstest.MapFile{Data: []byte("0x7481\n")},
		"etc/os-release":                          &fstest.MapFile{Data: []byte("ID=steamos\n")},
		"proc/sys/kernel/osrelease":               &fstest.MapFile{Data: []byte("6.5.0-valve\n")},
	}
}

func TestResolveDeviceIDDetectsWhenAvailable(t *testing.T) {
	id, err := resolveDeviceID(fakeLinuxRoot(), "")
	if err != nil {
		t.Fatal(err)
	}
	if id == "" {
		t.Fatal("resolveDeviceID() = \"\", want a detected id")
	}
}

func TestResolveDeviceIDPrefersOverride(t *testing.T) {
	id, err := resolveDeviceID(fakeLinuxRoot(), "explicit-device")
	if err != nil {
		t.Fatal(err)
	}
	if id != "explicit-device" {
		t.Errorf("resolveDeviceID() = %q, want the override to win", id)
	}
}

// TestResolveDeviceIDFailsOnUndetectableMachine is the Mac-corpus-home case
// plan A1 calls out explicitly: a root with no /proc, no DMI must require
// --device rather than silently minting a garbage id.
func TestResolveDeviceIDFailsOnUndetectableMachine(t *testing.T) {
	_, err := resolveDeviceID(fstest.MapFS{}, "")
	if err == nil {
		t.Fatal("resolveDeviceID() = nil error on an empty root (no /proc, no DMI); want a loud failure demanding --device")
	}
	if !strings.Contains(err.Error(), "--device") {
		t.Errorf("error %q does not mention --device", err.Error())
	}
}

func TestResolvePlatformIDDetectsWhenAvailable(t *testing.T) {
	id, err := resolvePlatformID(fakeLinuxRoot(), "")
	if err != nil {
		t.Fatal(err)
	}
	if id == "" {
		t.Fatal("resolvePlatformID() = \"\", want a detected id")
	}
}

func TestResolvePlatformIDPrefersOverride(t *testing.T) {
	id, err := resolvePlatformID(fakeLinuxRoot(), "explicit-platform")
	if err != nil {
		t.Fatal(err)
	}
	if id != "explicit-platform" {
		t.Errorf("resolvePlatformID() = %q, want the override to win", id)
	}
}

func TestResolvePlatformIDFailsOnUndetectableMachine(t *testing.T) {
	_, err := resolvePlatformID(fstest.MapFS{}, "")
	if err == nil {
		t.Fatal("resolvePlatformID() = nil error on an empty root; want a loud failure demanding --platform")
	}
	if !strings.Contains(err.Error(), "--platform") {
		t.Errorf("error %q does not mention --platform", err.Error())
	}
}

// --- doImport / runImport end to end, against the real fixtures ---

func testImportOptions(t *testing.T, logPath string) (importOptions, string) {
	t.Helper()
	dir := t.TempDir()
	return importOptions{
		LogPath:       logPath,
		Workload:      "control",
		Settings:      map[string]string{"resolution": "1920x1080", "preset": "high", "upscaler": "off"},
		Pass:          1,
		DeviceID:      "dev-test",
		PlatformID:    "plat-test",
		StorageSource: "internal",
		BundleRoot:    filepath.Join(dir, "bundles"),
		StorePath:     filepath.Join(dir, "index.sqlite"),
	}, dir
}

func TestDoImportUnparseableLogIsRefused(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.csv")
	if err := os.WriteFile(bad, []byte("not,a,mangohud,log\n1,2,3,4\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	o, _ := testImportOptions(t, bad)
	if _, _, err := doImport(fakeLinuxRoot(), o); err == nil {
		t.Fatal("doImport() = nil error for a log with no recognised header; a log that does not parse must never produce a bundle")
	}
	entries, _ := os.ReadDir(o.BundleRoot)
	if len(entries) != 0 {
		t.Errorf("doImport() left %d entries under %s after refusing an unparseable log; want none", len(entries), o.BundleRoot)
	}
}

func TestDoImportRealCaptureProducesAVerifiedBundle(t *testing.T) {
	o, _ := testImportOptions(t, realGameLog)
	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}

	if m.CaptureSource != "imported" {
		t.Errorf("CaptureSource = %q, want %q", m.CaptureSource, "imported")
	}
	if m.Primed {
		t.Error("Primed = true, want false by default - a human-played capture cannot prove this")
	}
	if m.CacheWarmed {
		t.Error("CacheWarmed = true, want false by default")
	}
	if m.BundleHash == "" {
		t.Fatal("BundleHash empty")
	}
	if m.DeviceID != "dev-test" || m.PlatformID != "plat-test" {
		t.Errorf("DeviceID/PlatformID = %s/%s, want dev-test/plat-test", m.DeviceID, m.PlatformID)
	}

	dir := filepath.Join(o.BundleRoot, m.RunID)
	if err := bundle.Verify(dir); err != nil {
		t.Fatalf("bundle.Verify() = %v, want nil", err)
	}

	if mt.FrameCount == 0 {
		t.Error("FrameCount = 0 on a real capture with thousands of frames")
	}
	if mt.FPSAvg <= 0 {
		t.Error("FPSAvg <= 0 on a real capture")
	}

	// The raw log must be present in the bundle, byte-for-byte, as frames.csv.
	raw, err := os.ReadFile(realGameLog)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dir, "frames.csv"))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(raw) {
		t.Error("frames.csv in the bundle does not match the source log byte-for-byte")
	}

	st, err := store.Open(o.StorePath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns("dev-test", "plat-test", "control", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() returned %d rows, want 1", len(rows))
	}
	if rows[0].Manifest.CaptureSource != "imported" {
		t.Errorf("indexed manifest CaptureSource = %q, want imported", rows[0].Manifest.CaptureSource)
	}
}

// TestDoImportSealsMetricsJSON is the import-path half of the fix that made
// bundles self-describing (see plan.sealPass / plan.AddMetrics for the run
// path): before this, an imported bundle had no metrics.json either, so
// `rigbench index` had no way to rebuild an imported run's row from disk.
func TestDoImportSealsMetricsJSON(t *testing.T) {
	// Uses the same fixture path as TestDoImportRealCaptureProducesAVerifiedBundle:
	// testImportOptions + realGameLog + fakeLinuxRoot are all already defined in
	// this file. Assert only the new artifact - the metric VALUES are already
	// covered by the existing tests.
	o, _ := testImportOptions(t, realGameLog)
	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}

	if _, ok := m.Files["metrics.json"]; !ok {
		t.Fatalf("metrics.json not sealed into imported bundle: %v", m.Files)
	}

	dir := filepath.Join(o.BundleRoot, m.RunID)
	raw, err := os.ReadFile(filepath.Join(dir, "metrics.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateMetrics(raw); err != nil {
		t.Fatalf("imported metrics.json fails its own schema: %v", err)
	}

	// The sealed file must equal what doImport returned - if these can drift,
	// the bundle stops being the source of truth the index is rebuilt from.
	var got metrics.Metrics
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got.FPSAvg != mt.FPSAvg || got.FrameCount != mt.FrameCount {
		t.Fatalf("sealed metrics.json (%+v) disagrees with returned metrics (%+v)", got, mt)
	}
}

func TestDoImportPrimedAndCacheWarmedOverridable(t *testing.T) {
	o, _ := testImportOptions(t, realDesktopLog)
	o.Primed = true
	o.CacheWarmed = true
	m, _, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}
	if !m.Primed || !m.CacheWarmed {
		t.Errorf("Primed=%v CacheWarmed=%v, want both true when explicitly passed", m.Primed, m.CacheWarmed)
	}
}

// TestDoImportSameLogTwiceDoesNotDuplicateTheIndex is the idempotent-reimport
// contract: importing the identical log under the identical
// device/platform/workload/pass twice must resolve to the same run_id (a
// deterministic hash of the log bytes, not a wall-clock timestamp - see
// doImport's RunID comment), so the second import reseals and re-indexes the
// same row rather than silently accumulating a duplicate that would
// double-count one physical capture in a comparison.
func TestDoImportSameLogTwiceDoesNotDuplicateTheIndex(t *testing.T) {
	o, _ := testImportOptions(t, realGameLog)

	m1, _, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}
	// Re-imported later, not within the same second.
	importNow = func() time.Time { return time.Now().Add(time.Hour) }
	t.Cleanup(func() { importNow = time.Now })
	m2, _, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}
	if m1.RunID != m2.RunID {
		t.Fatalf("re-importing the identical log produced a different run_id (%s vs %s); want the same deterministic id", m1.RunID, m2.RunID)
	}
	if m1.BundleHash != m2.BundleHash {
		t.Fatalf("re-importing the identical log produced a different bundle_hash (%s vs %s); the bundle content is identical, so the hash must match", m1.BundleHash, m2.BundleHash)
	}

	st, err := store.Open(o.StorePath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns(o.DeviceID, o.PlatformID, o.Workload, store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() returned %d rows after importing the same log twice, want exactly 1 (no duplicate)", len(rows))
	}
}

// TestDoImportDifferentPassIsADistinctRun proves the dedup above is scoped
// correctly: two genuinely different positions in the matrix (different
// --pass) must NOT collapse into one run just because they happen to share a
// device/platform/workload.
func TestDoImportDifferentPassIsADistinctRun(t *testing.T) {
	o1, dir := testImportOptions(t, realGameLog)
	o2 := o1
	o2.Pass = 2
	o2.BundleRoot = o1.BundleRoot
	o2.StorePath = o1.StorePath
	_ = dir

	m1, _, err := doImport(fakeLinuxRoot(), o1)
	if err != nil {
		t.Fatal(err)
	}
	m2, _, err := doImport(fakeLinuxRoot(), o2)
	if err != nil {
		t.Fatal(err)
	}
	if m1.RunID == m2.RunID {
		t.Fatal("two different passes produced the same run_id")
	}

	st, err := store.Open(o1.StorePath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns(o1.DeviceID, o1.PlatformID, o1.Workload, store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("SelectRuns() returned %d rows for two distinct passes, want 2", len(rows))
	}
}

// --- runImport CLI-level flag validation ---

func TestRunImportRequiresLog(t *testing.T) {
	if code := runImport([]string{"--workload", "control", "--settings", "a=b", "--device", "d", "--platform", "p"}); code != 2 {
		t.Errorf("runImport() = %d, want 2 (usage error) when --log is missing", code)
	}
}

func TestRunImportRequiresWorkload(t *testing.T) {
	if code := runImport([]string{"--log", realGameLog, "--settings", "a=b", "--device", "d", "--platform", "p"}); code != 2 {
		t.Errorf("runImport() = %d, want 2 (usage error) when --workload is missing", code)
	}
}

func TestRunImportRequiresSettings(t *testing.T) {
	if code := runImport([]string{"--log", realGameLog, "--workload", "control", "--device", "d", "--platform", "p"}); code != 2 {
		t.Errorf("runImport() = %d, want 2 (usage error) when --settings is missing", code)
	}
}

func TestRunImportRejectsBadStorageSource(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realGameLog, "--workload", "control", "--settings", "a=b",
		"--device", "d", "--platform", "p",
		"--storage-source", "cloud",
		"--bundles", filepath.Join(dir, "bundles"), "--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 2 {
		t.Errorf("runImport() = %d, want 2 for an invalid --storage-source", code)
	}
}

// TestRunImportEndToEnd exercises the full CLI path (flag parsing included)
// against a real fixture, mirroring what an operator actually types.
func TestRunImportEndToEnd(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realGameLog,
		"--workload", "control",
		"--settings", "resolution=1920x1080,preset=high,upscaler=off",
		"--device", "dev-cli", "--platform", "plat-cli",
		"--bundles", filepath.Join(dir, "bundles"),
		"--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 0 {
		t.Fatalf("runImport() = %d, want 0", code)
	}

	st, err := store.Open(filepath.Join(dir, "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns("dev-cli", "plat-cli", "control", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() = %d rows, want 1", len(rows))
	}
	if rows[0].Manifest.CaptureSource != "imported" {
		t.Errorf("CaptureSource = %q, want imported", rows[0].Manifest.CaptureSource)
	}
}

// --- --format cyberpunk ---

func testCyberpunkImportOptions(t *testing.T) (importOptions, string) {
	t.Helper()
	dir := t.TempDir()
	return importOptions{
		Format:        "cyberpunk",
		LogPath:       realCyberpunkFrames,
		SummaryPath:   realCyberpunkSummary,
		Workload:      "cyberpunk2077",
		Pass:          1,
		DeviceID:      "dev-test",
		PlatformID:    "plat-test",
		StorageSource: "internal",
		BundleRoot:    filepath.Join(dir, "bundles"),
		StorePath:     filepath.Join(dir, "index.sqlite"),
	}, dir
}

// TestDoImportCyberpunkWithSummaryProducesAScoredBenchmarkBundle is the
// end-to-end round trip the task exists to prove: the real fixture ->
// sealed bundle that passes bundle.Verify, capture_source=benchmark, a
// native score close to summary.json's 57.76768112182617, and settings
// populated from the summary (not an operator claim - none was even given
// here, proving --settings is genuinely optional when --summary is present).
func TestDoImportCyberpunkWithSummaryProducesAScoredBenchmarkBundle(t *testing.T) {
	o, _ := testCyberpunkImportOptions(t)
	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}

	if m.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want %q", m.CaptureSource, "benchmark")
	}
	if m.CaptureTool != "cyberpunk-benchmark" {
		t.Errorf("CaptureTool = %q, want %q", m.CaptureTool, "cyberpunk-benchmark")
	}
	if m.SteamBuildID != "2.31" {
		t.Errorf("SteamBuildID = %q, want %q (gameVersion)", m.SteamBuildID, "2.31")
	}
	if m.SettingsHash == "" {
		t.Error("SettingsHash empty - a summary was supplied, this should be the hash of its bytes")
	}
	if m.NativeScore == nil {
		t.Fatal("NativeScore = nil, want the summary's averageFps")
	}
	const wantAvgFps = 57.76768112182617
	if !closeToF(*m.NativeScore, wantAvgFps, 0.001) {
		t.Errorf("NativeScore = %v, want ~%v", *m.NativeScore, wantAvgFps)
	}
	if m.NativeScoreUnit != "fps_avg" {
		t.Errorf("NativeScoreUnit = %q, want %q", m.NativeScoreUnit, "fps_avg")
	}
	wantSettings := map[string]string{
		"preset": "RayTracingLow", "resolution": "2560x1440",
		"vsync": "off", "ray_tracing": "on", "upscaler": "fsr2", "upscaler_quality": "0",
	}
	for k, v := range wantSettings {
		if got := m.Settings[k]; got != v {
			t.Errorf("Settings[%q] = %q, want %q", k, got, v)
		}
	}

	// The metrics.Compute()'d fps_avg (from frames.csv alone) must agree
	// with the summary's own averageFps within a small tolerance - this is
	// the cross-check that the trace was reconstructed correctly.
	if !closeToF(mt.FPSAvg, wantAvgFps, 0.5) {
		t.Errorf("computed fps_avg = %v, want ~%v (summary averageFps) within 0.5", mt.FPSAvg, wantAvgFps)
	}
	if mt.FrameCount != 3711 {
		t.Errorf("FrameCount = %d, want 3711", mt.FrameCount)
	}
	t.Logf("computed fps_avg=%.4f summary averageFps=%.4f fps_1pct_low=%.4f pacing_ms=%.4f bundle_hash=%s",
		mt.FPSAvg, wantAvgFps, mt.FPS1PercentLow, mt.PacingMs, m.BundleHash)

	dir := filepath.Join(o.BundleRoot, m.RunID)
	if err := bundle.Verify(dir); err != nil {
		t.Fatalf("bundle.Verify() = %v, want nil", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "summary.json")); err != nil {
		t.Errorf("summary.json not present in the bundle: %v", err)
	}

	// The manifest this run produced must itself validate against the
	// published schema - proves the new capture_source/capture_tool enum
	// values were actually added to internal/schema/v1/manifest.schema.json,
	// not just to the Go struct.
	mj, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateManifest(mj); err != nil {
		t.Fatalf("schema.ValidateManifest() = %v, want nil", err)
	}

	st, err := store.Open(o.StorePath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns("dev-test", "plat-test", "cyberpunk2077", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() returned %d rows, want 1", len(rows))
	}
	if rows[0].Manifest.CaptureSource != "benchmark" {
		t.Errorf("indexed manifest CaptureSource = %q, want benchmark", rows[0].Manifest.CaptureSource)
	}
}

// TestDoImportCyberpunkWithoutSummaryStillImportsFramesOnly proves --summary
// is genuinely optional (task spec): frames.csv alone still produces a valid
// scored bundle, just with no native score and no settings unless the
// operator supplies --settings. capture_source is still "benchmark" - the
// frames.csv itself can only be produced by the game's benchmark mode,
// regardless of whether the summary was attached.
func TestDoImportCyberpunkWithoutSummaryStillImportsFramesOnly(t *testing.T) {
	o, _ := testCyberpunkImportOptions(t)
	o.SummaryPath = ""
	o.Settings = map[string]string{"resolution": "2560x1440", "preset": "RayTracingLow"}

	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}
	if m.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want %q even with no summary", m.CaptureSource, "benchmark")
	}
	if m.NativeScore != nil {
		t.Errorf("NativeScore = %v, want nil with no summary", *m.NativeScore)
	}
	if m.SettingsHash != "" {
		t.Errorf("SettingsHash = %q, want empty with no summary to read back", m.SettingsHash)
	}
	if m.Settings["resolution"] != "2560x1440" {
		t.Errorf("Settings[resolution] = %q, want the operator-supplied value preserved", m.Settings["resolution"])
	}
	if mt.FrameCount != 3711 {
		t.Errorf("FrameCount = %d, want 3711", mt.FrameCount)
	}

	dir := filepath.Join(o.BundleRoot, m.RunID)
	if err := bundle.Verify(dir); err != nil {
		t.Fatalf("bundle.Verify() = %v, want nil", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "summary.json")); !os.IsNotExist(err) {
		t.Errorf("summary.json present in the bundle with no --summary given: err=%v", err)
	}
}

// TestDoImportCyberpunkSameFramesDifferentSummaryIsADistinctRun proves the
// RunID hash folds in the summary bytes when present - two imports of the
// IDENTICAL frames.csv paired with two DIFFERENT summary.json files are not
// the same evidence and must not collide onto one run_id (see doImport's
// RunID comment).
func TestDoImportCyberpunkSameFramesDifferentSummaryIsADistinctRun(t *testing.T) {
	o1, dir := testCyberpunkImportOptions(t)

	// A second, deliberately different summary (different averageFps) in the
	// same temp dir, so only the summary content differs from o1.
	altSummary := filepath.Join(dir, "alt-summary.json")
	raw, err := os.ReadFile(realCyberpunkSummary)
	if err != nil {
		t.Fatal(err)
	}
	altRaw := strings.Replace(string(raw), "57.76768112182617", "12.3456", 1)
	if altRaw == string(raw) {
		t.Fatal("test fixture setup: replacement did not change the summary content")
	}
	if err := os.WriteFile(altSummary, []byte(altRaw), 0o644); err != nil {
		t.Fatal(err)
	}

	o2 := o1
	o2.SummaryPath = altSummary

	m1, _, err := doImport(fakeLinuxRoot(), o1)
	if err != nil {
		t.Fatal(err)
	}
	m2, _, err := doImport(fakeLinuxRoot(), o2)
	if err != nil {
		t.Fatal(err)
	}
	if m1.RunID == m2.RunID {
		t.Fatal("identical frames.csv with two different summary.json files produced the same run_id")
	}
}

func TestDoImportCyberpunkUnparseableFramesIsRefused(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.csv")
	if err := os.WriteFile(bad, []byte("not,a,cyberpunk,log\n1,2,3,4\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	o, _ := testCyberpunkImportOptions(t)
	o.LogPath = bad
	if _, _, err := doImport(fakeLinuxRoot(), o); err == nil {
		t.Fatal("doImport() = nil error for a frames.csv with no recognised header; want a refusal")
	}
}

func TestDoImportCyberpunkMalformedSummaryIsRefused(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad-summary.json")
	if err := os.WriteFile(bad, []byte("{not valid json"), 0o644); err != nil {
		t.Fatal(err)
	}
	o, _ := testCyberpunkImportOptions(t)
	o.SummaryPath = bad
	if _, _, err := doImport(fakeLinuxRoot(), o); err == nil {
		t.Fatal("doImport() = nil error for a malformed summary.json; want a refusal")
	}
	entries, _ := os.ReadDir(o.BundleRoot)
	if len(entries) != 0 {
		t.Errorf("doImport() left %d entries under %s after refusing a malformed summary; want none", len(entries), o.BundleRoot)
	}
}

// --- --format alien-isolation ---

const realAlienIsolationFrames = "../../internal/capture/testdata/alien-isolation/benchmark-2560x1440-vsync-capped.csv"

func testAlienIsolationImportOptions(t *testing.T) (importOptions, string) {
	t.Helper()
	dir := t.TempDir()
	return importOptions{
		Format:        "alien-isolation",
		LogPath:       realAlienIsolationFrames,
		Workload:      "alien-isolation",
		Settings:      map[string]string{"resolution": "2560x1440", "vsync": "on"},
		Pass:          1,
		DeviceID:      "dev-test",
		PlatformID:    "plat-test",
		StorageSource: "internal",
		BundleRoot:    filepath.Join(dir, "bundles"),
		StorePath:     filepath.Join(dir, "index.sqlite"),
	}, dir
}

// TestDoImportAlienIsolationProducesAggregateBenchmarkBundle proves the
// aggregate-result contract end to end through the import path: the real
// fixture -> sealed bundle, capture_source=benchmark (the game's own
// benchmark writer, same standing as --format cyberpunk), capture_tool =
// "alien-isolation", and computed metrics with Aggregate=true and
// FPS1PercentLow left at its honest zero (no per-frame data in this format).
func TestDoImportAlienIsolationProducesAggregateBenchmarkBundle(t *testing.T) {
	o, _ := testAlienIsolationImportOptions(t)
	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}

	if m.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want %q - the game's own benchmark writer, same standing as --format cyberpunk", m.CaptureSource, "benchmark")
	}
	if m.CaptureTool != "alien-isolation" {
		t.Errorf("CaptureTool = %q, want %q", m.CaptureTool, "alien-isolation")
	}
	if m.NativeScore != nil {
		t.Errorf("NativeScore = %v, want nil - no summary equivalent exists for this format", *m.NativeScore)
	}

	if !mt.Aggregate {
		t.Error("Metrics.Aggregate = false, want true")
	}
	if mt.FrameCount != 5 {
		t.Errorf("FrameCount = %d, want 5", mt.FrameCount)
	}
	if mt.FPS1PercentLow != 0 {
		t.Errorf("FPS1PercentLow = %v, want 0 - no per-frame data to derive a percentile from", mt.FPS1PercentLow)
	}
	if mt.FPSAvg <= 0 {
		t.Errorf("FPSAvg = %v, want > 0", mt.FPSAvg)
	}
	t.Logf("computed fps_avg=%.4f frame_count=%d aggregate=%v bundle_hash=%s", mt.FPSAvg, mt.FrameCount, mt.Aggregate, m.BundleHash)
}

func TestDoImportAlienIsolationUnparseableLogIsRefused(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.csv")
	if err := os.WriteFile(bad, []byte("not,an,alien,isolation,log\n1,2,3,4,5\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	o, _ := testAlienIsolationImportOptions(t)
	o.LogPath = bad
	if _, _, err := doImport(fakeLinuxRoot(), o); err == nil {
		t.Fatal("doImport() = nil error for a CSV with no recognised Alien: Isolation header; want a refusal")
	}
}

// TestDoImportUnknownFormatIsRejected is the regression test for the
// whole-branch-review gap: doImport's dispatch used to treat ANY non-
// "cyberpunk" format string as mangohud, so an unrecognised --format value
// (a typo, or a future format string CLI validation hasn't caught up to yet)
// would silently parse the log using the WRONG adapter instead of failing
// loudly. Calls doImport directly - not through runImport - because
// runImport's own flag validation is a separate, earlier gate that must not
// be the only thing standing between a bogus Format value and a plausible
// wrong number.
func TestDoImportUnknownFormatIsRejected(t *testing.T) {
	o, _ := testAlienIsolationImportOptions(t)
	o.Format = "presentmon-ng" // not mangohud, not cyberpunk, not alien-isolation
	_, _, err := doImport(fakeLinuxRoot(), o)
	if err == nil {
		t.Fatal("doImport() = nil error for an unknown Format; want a refusal, not a silent mangohud parse")
	}
	if !strings.Contains(err.Error(), "unknown --format") {
		t.Errorf("doImport() error = %v, want it to name the unknown format", err)
	}
}

// --- runImport CLI-level: --format/--summary flags ---

func TestRunImportRejectsBadFormat(t *testing.T) {
	if code := runImport([]string{
		"--log", realCyberpunkFrames, "--workload", "w", "--format", "presentmon-ng",
		"--device", "d", "--platform", "p",
	}); code != 2 {
		t.Errorf("runImport() = %d, want 2 for an unrecognised --format", code)
	}
}

func TestRunImportRejectsSummaryWithoutCyberpunkFormat(t *testing.T) {
	if code := runImport([]string{
		"--log", realGameLog, "--workload", "w", "--settings", "a=b",
		"--summary", realCyberpunkSummary,
		"--device", "d", "--platform", "p",
	}); code != 2 {
		t.Errorf("runImport() = %d, want 2 for --summary without --format cyberpunk", code)
	}
}

func TestRunImportCyberpunkSummaryMakesSettingsOptional(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realCyberpunkFrames, "--workload", "w", "--format", "cyberpunk",
		"--summary", realCyberpunkSummary,
		"--device", "d", "--platform", "p",
		"--bundles", filepath.Join(dir, "bundles"), "--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 0 {
		t.Errorf("runImport() = %d, want 0 - --summary supplies its own settings, so --settings must not be required", code)
	}
}

func TestRunImportCyberpunkWithoutSummaryStillRequiresSettings(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realCyberpunkFrames, "--workload", "w", "--format", "cyberpunk",
		"--device", "d", "--platform", "p",
		"--bundles", filepath.Join(dir, "bundles"), "--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 2 {
		t.Errorf("runImport() = %d, want 2 (usage error) for --format cyberpunk with neither --summary nor --settings", code)
	}
}

// TestRunImportCyberpunkEndToEnd exercises the full CLI path against the real
// fixtures, mirroring what an operator actually types for the first scored
// game bundle.
func TestRunImportCyberpunkEndToEnd(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realCyberpunkFrames,
		"--format", "cyberpunk",
		"--summary", realCyberpunkSummary,
		"--workload", "cyberpunk2077",
		"--device", "dev-cli", "--platform", "plat-cli",
		"--bundles", filepath.Join(dir, "bundles"),
		"--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 0 {
		t.Fatalf("runImport() = %d, want 0", code)
	}

	st, err := store.Open(filepath.Join(dir, "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns("dev-cli", "plat-cli", "cyberpunk2077", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() = %d rows, want 1", len(rows))
	}
	if rows[0].Manifest.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want benchmark", rows[0].Manifest.CaptureSource)
	}
	if rows[0].Manifest.NativeScore == nil {
		t.Fatal("NativeScore = nil, want the summary's averageFps")
	}
}

// TestRunImportAlienIsolationEndToEnd exercises the full CLI path against
// the real fixture, mirroring TestRunImportCyberpunkEndToEnd for the other
// benchmark-mode format.
func TestRunImportAlienIsolationEndToEnd(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realAlienIsolationFrames,
		"--format", "alien-isolation",
		"--settings", "resolution=2560x1440,vsync=on",
		"--workload", "alien-isolation",
		"--device", "dev-cli", "--platform", "plat-cli",
		"--bundles", filepath.Join(dir, "bundles"),
		"--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 0 {
		t.Fatalf("runImport() = %d, want 0", code)
	}

	st, err := store.Open(filepath.Join(dir, "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns("dev-cli", "plat-cli", "alien-isolation", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() = %d rows, want 1", len(rows))
	}
	if rows[0].Manifest.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want benchmark", rows[0].Manifest.CaptureSource)
	}
	if !rows[0].Metrics.Aggregate {
		t.Error("Metrics.Aggregate = false, want true")
	}
}

// --- --format source-timedemo ---

const realSourceTimedemoFixture = "../../internal/capture/testdata/source-timedemo/portal2-statsfile.txt"

func testSourceTimedemoImportOptions(t *testing.T) (importOptions, string) {
	t.Helper()
	dir := t.TempDir()
	return importOptions{
		Format:        "source-timedemo",
		LogPath:       realSourceTimedemoFixture,
		Workload:      "portal2",
		Settings:      map[string]string{"resolution": "1920x1080", "vsync": "off"},
		Pass:          1,
		DeviceID:      "dev-test",
		PlatformID:    "plat-test",
		StorageSource: "internal",
		BundleRoot:    filepath.Join(dir, "bundles"),
		StorePath:     filepath.Join(dir, "index.sqlite"),
	}, dir
}

// TestDoImportSourceTimedemoProducesAggregateBenchmarkBundle mirrors
// TestDoImportAlienIsolationProducesAggregateBenchmarkBundle for the other
// single-average benchmark-mode format: the real fixture -> sealed bundle,
// capture_source=benchmark (the engine's own timedemo writer), capture_tool =
// "source-timedemo", and computed metrics with Aggregate=true and
// FPS1PercentLow left at its honest zero (no per-frame data in this format).
func TestDoImportSourceTimedemoProducesAggregateBenchmarkBundle(t *testing.T) {
	o, _ := testSourceTimedemoImportOptions(t)
	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}

	if m.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want %q - the engine's own timedemo writer, same standing as --format alien-isolation", m.CaptureSource, "benchmark")
	}
	if m.CaptureTool != "source-timedemo" {
		t.Errorf("CaptureTool = %q, want %q", m.CaptureTool, "source-timedemo")
	}
	if m.NativeScore != nil {
		t.Errorf("NativeScore = %v, want nil - no summary equivalent exists for this format", *m.NativeScore)
	}

	if !mt.Aggregate {
		t.Error("Metrics.Aggregate = false, want true")
	}
	if mt.FrameCount != 1 {
		t.Errorf("FrameCount = %d, want 1", mt.FrameCount)
	}
	if mt.FPS1PercentLow != 0 {
		t.Errorf("FPS1PercentLow = %v, want 0 - no per-frame data to derive a percentile from", mt.FPS1PercentLow)
	}
	if !closeToF(mt.FPSAvg, 60.0, 0.01) {
		t.Errorf("FPSAvg = %v, want ~60.0 (the fixture's own timedemo result)", mt.FPSAvg)
	}
	t.Logf("computed fps_avg=%.4f frame_count=%d aggregate=%v bundle_hash=%s", mt.FPSAvg, mt.FrameCount, mt.Aggregate, m.BundleHash)
}

func TestDoImportSourceTimedemoUnparseableLogIsRefused(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.log")
	if err := os.WriteFile(bad, []byte("Loading map...\nsv_cheats 1\nno timedemo result here\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	o, _ := testSourceTimedemoImportOptions(t)
	o.LogPath = bad
	if _, _, err := doImport(fakeLinuxRoot(), o); err == nil {
		t.Fatal("doImport() = nil error for a log with no recognised timedemo result line; want a refusal")
	}
}

// TestRunImportSourceTimedemoEndToEnd exercises the full CLI path against the
// real fixture, mirroring TestRunImportAlienIsolationEndToEnd for the other
// single-average benchmark-mode format.
func TestRunImportSourceTimedemoEndToEnd(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realSourceTimedemoFixture,
		"--format", "source-timedemo",
		"--settings", "resolution=1920x1080,vsync=off",
		"--workload", "portal2",
		"--device", "dev-cli", "--platform", "plat-cli",
		"--bundles", filepath.Join(dir, "bundles"),
		"--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 0 {
		t.Fatalf("runImport() = %d, want 0", code)
	}

	st, err := store.Open(filepath.Join(dir, "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns("dev-cli", "plat-cli", "portal2", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() = %d rows, want 1", len(rows))
	}
	if rows[0].Manifest.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want benchmark", rows[0].Manifest.CaptureSource)
	}
	if !rows[0].Metrics.Aggregate {
		t.Error("Metrics.Aggregate = false, want true")
	}
}

func closeToF(a, b, tol float64) bool {
	d := a - b
	if d < 0 {
		d = -d
	}
	return d <= tol
}

// --- --format metro-exodus ---

const realMetroExodusFrames = "../../internal/capture/testdata/metro-exodus/res_csv-extreme-1080p-rtoff.csv"

func testMetroExodusImportOptions(t *testing.T) (importOptions, string) {
	t.Helper()
	dir := t.TempDir()
	return importOptions{
		Format:        "metro-exodus",
		LogPath:       realMetroExodusFrames,
		Workload:      "metro-exodus",
		Settings:      map[string]string{"resolution": "1920x1080", "preset": "extreme", "ray_tracing": "off"},
		Pass:          1,
		DeviceID:      "dev-test",
		PlatformID:    "plat-test",
		StorageSource: "internal",
		BundleRoot:    filepath.Join(dir, "bundles"),
		StorePath:     filepath.Join(dir, "index.sqlite"),
	}, dir
}

// TestDoImportMetroExodusProducesPerFrameBenchmarkBundle mirrors
// TestDoImportAlienIsolationProducesAggregateBenchmarkBundle/
// TestDoImportSourceTimedemoProducesAggregateBenchmarkBundle, but for the
// PER-FRAME benchmark-mode format: the real fixture -> sealed bundle,
// capture_source=benchmark (the game's own benchmark writer), capture_tool =
// "metro-exodus", and computed metrics with Aggregate=false and the full
// distribution figures populated (unlike alien-isolation/source-timedemo,
// this format has real per-frame data to derive them from).
func TestDoImportMetroExodusProducesPerFrameBenchmarkBundle(t *testing.T) {
	o, _ := testMetroExodusImportOptions(t)
	m, mt, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatal(err)
	}

	if m.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want %q - the game's own benchmark writer, same standing as --format alien-isolation", m.CaptureSource, "benchmark")
	}
	if m.CaptureTool != "metro-exodus" {
		t.Errorf("CaptureTool = %q, want %q", m.CaptureTool, "metro-exodus")
	}
	if m.NativeScore != nil {
		t.Errorf("NativeScore = %v, want nil - no summary equivalent exists for this format", *m.NativeScore)
	}

	if mt.Aggregate {
		t.Error("Metrics.Aggregate = true, want false - this format IS per-frame data")
	}
	if mt.FrameCount != 3367 {
		t.Errorf("FrameCount = %d, want 3367", mt.FrameCount)
	}
	if mt.FPSAvg <= 0 {
		t.Errorf("FPSAvg = %v, want > 0", mt.FPSAvg)
	}
	if mt.FPS1PercentLow <= 0 {
		t.Errorf("FPS1PercentLow = %v, want > 0 - per-frame data exists to derive this from", mt.FPS1PercentLow)
	}
	t.Logf("computed fps_avg=%.4f fps_1pct_low=%.4f frame_count=%d aggregate=%v bundle_hash=%s",
		mt.FPSAvg, mt.FPS1PercentLow, mt.FrameCount, mt.Aggregate, m.BundleHash)
}

func TestDoImportMetroExodusUnparseableLogIsRefused(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "bad.csv")
	if err := os.WriteFile(bad, []byte("not,a,metro,exodus,log\n1,2,3,4,5\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	o, _ := testMetroExodusImportOptions(t)
	o.LogPath = bad
	if _, _, err := doImport(fakeLinuxRoot(), o); err == nil {
		t.Fatal("doImport() = nil error for a CSV with no recognised Metro Exodus header; want a refusal")
	}
}

// TestRunImportMetroExodusEndToEnd exercises the full CLI path against the
// real fixture, mirroring TestRunImportAlienIsolationEndToEnd/
// TestRunImportSourceTimedemoEndToEnd for the per-frame benchmark-mode format.
func TestRunImportMetroExodusEndToEnd(t *testing.T) {
	dir := t.TempDir()
	code := runImport([]string{
		"--log", realMetroExodusFrames,
		"--format", "metro-exodus",
		"--settings", "resolution=1920x1080,preset=extreme,ray_tracing=off",
		"--workload", "metro-exodus",
		"--device", "dev-cli", "--platform", "plat-cli",
		"--bundles", filepath.Join(dir, "bundles"),
		"--store", filepath.Join(dir, "index.sqlite"),
	})
	if code != 0 {
		t.Fatalf("runImport() = %d, want 0", code)
	}

	st, err := store.Open(filepath.Join(dir, "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, _, err := st.SelectRuns("dev-cli", "plat-cli", "metro-exodus", store.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("SelectRuns() = %d rows, want 1", len(rows))
	}
	if rows[0].Manifest.CaptureSource != "benchmark" {
		t.Errorf("CaptureSource = %q, want benchmark", rows[0].Manifest.CaptureSource)
	}
	if rows[0].Metrics.Aggregate {
		t.Error("Metrics.Aggregate = true, want false")
	}
}

// --build-id: fills steam_build_id for a format that self-reports none, and a
// self-reported build still wins — the provenance a non-Cyberpunk game needs to
// be APPROVED downstream (couchrig requires gameBuildId).
func TestDoImportOperatorBuildIDFillsWhenFormatSelfReportsNone(t *testing.T) {
	o, _ := testImportOptions(t, realGameLog) // mangohud format self-reports no build
	o.BuildID = "4940658"
	m, _, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatalf("doImport: %v", err)
	}
	if m.SteamBuildID != "4940658" {
		t.Errorf("SteamBuildID = %q, want operator-supplied 4940658", m.SteamBuildID)
	}
}

func TestDoImportSelfReportedBuildWinsOverOperatorBuildID(t *testing.T) {
	dir := t.TempDir()
	o := importOptions{
		Format: "cyberpunk", LogPath: realCyberpunkFrames, SummaryPath: realCyberpunkSummary,
		Workload: "cyberpunk2077", BuildID: "operator-wrong-9999", Pass: 1,
		DeviceID: "dev-test", PlatformID: "plat-test", StorageSource: "internal",
		BundleRoot: filepath.Join(dir, "bundles"), StorePath: filepath.Join(dir, "index.sqlite"),
	}
	m, _, err := doImport(fakeLinuxRoot(), o)
	if err != nil {
		t.Fatalf("doImport: %v", err)
	}
	if m.SteamBuildID == "operator-wrong-9999" || m.SteamBuildID == "" {
		t.Errorf("cyberpunk's self-reported build must win over --build-id, got %q", m.SteamBuildID)
	}
}

// TestDoImportPairedPresentCaptureIsRefused: a capture emitting more than one
// present per displayed frame must never become a bundle.
//
// This is stricter than the frame-cap warning on purpose. A capped run is an
// honest measurement of a capped configuration - it is merely not comparable,
// so it warns and imports. A paired-present run is not honest: FPSAvg is
// 1000/mean(frametime) over every present, so phantom presents halve the mean
// and it reports roughly TWICE the displayed rate. On the real Witcher 3
// capture used here that is ~42 fps against a true ~34.
//
// Nothing else catches it. isCorruptFrametime compares a frame's frametime to
// its own elapsed-column delta, and a phantom present is internally
// consistent - it really was presented a fraction of a millisecond after the
// previous one. The data is not corrupt, it is describing something other
// than displayed frames, and the resulting number is entirely plausible for
// the resolution. So it would have published clean and wrong.
func TestDoImportPairedPresentCaptureIsRefused(t *testing.T) {
	o, _ := testImportOptions(t, "../../testdata/mangohud-game/steamos-navi33-witcher3-dx11-paired-1.csv")
	_, _, err := doImport(fakeLinuxRoot(), o)
	if err == nil {
		t.Fatal("doImport() = nil error for a paired-present capture; FPSAvg would be ~2x the displayed rate and must never be sealed into a bundle")
	}
	// Assert on a distinctive PHRASE, not the word "paired" - the fixture's
	// own filename contains "paired" and error messages embed the log path,
	// so a substring check on that word passes for any failure at all.
	if !strings.Contains(err.Error(), "more than one present") {
		t.Errorf("doImport() error = %q, want it to name the paired-present problem so the operator knows why", err)
	}
	entries, _ := os.ReadDir(o.BundleRoot)
	if len(entries) != 0 {
		t.Errorf("doImport() left %d entries under %s after refusing a paired-present capture; want none", len(entries), o.BundleRoot)
	}
}
