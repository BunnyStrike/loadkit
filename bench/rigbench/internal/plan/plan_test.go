package plan

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/recipe"
	"github.com/bunnystrike/rigbench/internal/sensors"
)

func TestLoadPlan(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "t.yaml")
	os.WriteFile(p, []byte(`
name: tier0
tier: "0"
passes: 3
max_spread_pct: 5
workloads: [blender, y-cruncher]
`), 0o644)

	pl, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if pl.Passes != 3 || pl.MaxSpreadPct != 5 {
		t.Errorf("got %+v", pl)
	}
	if len(pl.Workloads) != 2 {
		t.Errorf("Workloads = %v", pl.Workloads)
	}
}

func TestLoadRejectsSinglePassPlan(t *testing.T) {
	path := filepath.Join(t.TempDir(), "one.yaml")
	os.WriteFile(path, []byte("name: one\npasses: 1\nworkloads:\n  - alien-isolation\n"), 0o644)

	_, err := Load(path)
	if err == nil {
		t.Fatal("a single-pass plan must be rejected - one pass has no spread to check")
	}
	if !strings.Contains(err.Error(), "passes must be >= 2") {
		t.Errorf("error = %v", err)
	}
}

func TestLoadAcceptsTwoPassPlan(t *testing.T) {
	path := filepath.Join(t.TempDir(), "two.yaml")
	os.WriteFile(path, []byte("name: two\npasses: 2\nworkloads:\n  - alien-isolation\n"), 0o644)

	if _, err := Load(path); err != nil {
		t.Fatalf("a two-pass plan must load: %v", err)
	}
}

func TestPlanWithZeroPassesIsRejected(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "t.yaml")
	os.WriteFile(p, []byte("name: bad\npasses: 0\nworkloads: [x]\n"), 0o644)
	if _, err := Load(p); err == nil {
		t.Fatal("Load() = nil for a plan with 0 passes; a single-pass figure has no spread and must be deliberate")
	}
}

func TestPlanWithNoWorkloadsIsRejected(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "t.yaml")
	os.WriteFile(p, []byte("name: empty\npasses: 3\nworkloads: []\n"), 0o644)
	if _, err := Load(p); err == nil {
		t.Fatal("Load() = nil for a plan with no workloads")
	}
}

func TestShippedTier0PlanIsValid(t *testing.T) {
	pl, err := Load("../../plans/tier0.yaml")
	if err != nil {
		t.Fatalf("shipped tier0 plan does not load: %v", err)
	}
	// The ids referenced here must match a real recipe's `id:` field
	// (recipes/*.yaml) - blender's is "blender-monster", not "blender": it
	// was renamed when the recipe became single-scene. This loads every
	// shipped recipe and cross-checks, so a future rename of a recipe id
	// that forgets to update the plan fails the suite instead of failing
	// silently on the device with "no recipe for workload".
	recipes, err := recipe.Load("../../recipes")
	if err != nil {
		t.Fatalf("recipes did not load: %v", err)
	}
	for _, id := range pl.WorkloadIDs() {
		if _, ok := recipes[id]; !ok {
			t.Errorf("plans/tier0.yaml references workload %q, but no recipe with that id exists", id)
		}
	}
}

// --- Workload: bare string vs. mapping form ---

func TestLoadAcceptsBareStringWorkloads(t *testing.T) {
	path := filepath.Join(t.TempDir(), "p.yaml")
	os.WriteFile(path, []byte("name: t\npasses: 3\nworkloads:\n  - blender-monster\n  - 7zip\n"), 0o644)

	p, err := Load(path)
	if err != nil {
		t.Fatalf("bare-string workloads must keep loading: %v", err)
	}
	if len(p.Workloads) != 2 || p.Workloads[0].ID != "blender-monster" {
		t.Fatalf("workloads = %+v", p.Workloads)
	}
	if p.Workloads[0].Settings != nil || p.Workloads[0].CacheWarmed != nil {
		t.Error("a bare string must carry no constraints")
	}
	if got := p.WorkloadIDs(); len(got) != 2 || got[1] != "7zip" {
		t.Errorf("WorkloadIDs = %v", got)
	}
}

func TestLoadAcceptsMappingWorkloads(t *testing.T) {
	path := filepath.Join(t.TempDir(), "p.yaml")
	os.WriteFile(path, []byte(`name: t
passes: 3
workloads:
  - id: alien-isolation
    settings:
      resolution: "3840x2160"
    cache_warmed: true
`), 0o644)

	p, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	w := p.Workloads[0]
	if w.ID != "alien-isolation" || w.Settings["resolution"] != "3840x2160" {
		t.Fatalf("workload = %+v", w)
	}
	if w.CacheWarmed == nil || !*w.CacheWarmed {
		t.Error("cache_warmed: true must be captured")
	}
	if w.Primed != nil {
		t.Error("an unspecified constraint must stay nil, not default to false")
	}
}

// Mixed forms in one file must work - that is what makes migrating a plan
// incremental rather than all-or-nothing.
func TestLoadAcceptsMixedWorkloadForms(t *testing.T) {
	path := filepath.Join(t.TempDir(), "p.yaml")
	os.WriteFile(path, []byte("name: t\npasses: 3\nworkloads:\n  - 7zip\n  - id: alien-isolation\n    settings:\n      resolution: \"4k\"\n"), 0o644)

	p, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(p.Workloads) != 2 || p.Workloads[0].ID != "7zip" || p.Workloads[1].Settings["resolution"] != "4k" {
		t.Errorf("workloads = %+v", p.Workloads)
	}
}

func TestLoadRejectsWorkloadMappingWithoutID(t *testing.T) {
	path := filepath.Join(t.TempDir(), "p.yaml")
	os.WriteFile(path, []byte("name: t\npasses: 3\nworkloads:\n  - settings:\n      resolution: \"4k\"\n"), 0o644)

	if _, err := Load(path); err == nil {
		t.Fatal("a workload mapping with no id must be rejected")
	}
}

func TestWorkloadFilter(t *testing.T) {
	warm := true
	w := Workload{ID: "alien-isolation", Settings: map[string]string{"resolution": "4k"}, CacheWarmed: &warm}
	f := w.Filter()
	if f.Settings["resolution"] != "4k" {
		t.Errorf("filter settings = %+v", f.Settings)
	}
	if f.CacheWarmed == nil || !*f.CacheWarmed {
		t.Error("cache_warmed constraint lost")
	}
	if f.Primed != nil {
		t.Error("an unspecified constraint must not become a filter")
	}
	if bare := (Workload{ID: "x"}).Filter(); bare.CacheWarmed != nil || len(bare.Settings) != 0 {
		t.Errorf("a bare workload must produce an empty filter, got %+v", bare)
	}
}

// --- resolveWorkdir ---

func TestResolveWorkdir(t *testing.T) {
	cases := []struct {
		name, root, workdir, want string
	}{
		{"local dev default root", "tools", "tools/blender", "tools/blender"},
		{"device root, blender", "/home/deck/rigbench-tools", "tools/blender", "/home/deck/rigbench-tools/blender"},
		{"device root, y-cruncher", "/home/deck/rigbench-tools", "tools/y-cruncher", "/home/deck/rigbench-tools/y-cruncher"},
		{"empty workdir passes through", "/home/deck/rigbench-tools", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := resolveWorkdir(c.root, c.workdir); got != c.want {
				t.Errorf("resolveWorkdir(%q, %q) = %q, want %q", c.root, c.workdir, got, c.want)
			}
		})
	}
}

// --- runOnce ---

func TestRunOnceCapturesOutput(t *testing.T) {
	dir := t.TempDir()
	tgt := recipe.Target{Command: []string{"/bin/sh", "-c", "echo score: 42.5"}}
	out, framesPath, err := runOnce(tgt, dir)
	if err != nil {
		t.Fatal(err)
	}
	if framesPath != "" {
		t.Errorf("framesPath = %q, want empty (capture not requested)", framesPath)
	}
	if !strings.Contains(out, "score: 42.5") {
		t.Errorf("out = %q, want it to contain the command's output", out)
	}
}

func TestRunOnceSurfacesNonZeroExit(t *testing.T) {
	tgt := recipe.Target{Command: []string{"/bin/sh", "-c", "exit 3"}}
	if _, _, err := runOnce(tgt, t.TempDir()); err == nil {
		t.Fatal("runOnce() = nil error for a command that exited non-zero")
	}
}

func TestRunOnceRejectsEmptyCommand(t *testing.T) {
	if _, _, err := runOnce(recipe.Target{}, t.TempDir()); err == nil {
		t.Fatal("runOnce() = nil error for a recipe target with no command")
	}
}

// --- buildManifest ---

func testDevicePlatform() (device.Info, platform.Info) {
	return device.Info{ID: "dev1"}, platform.Info{ID: "plat1"}
}

func TestBuildManifestSetsNativeScoreWhenExpected(t *testing.T) {
	dev, plat := testDevicePlatform()
	tgt := recipe.Target{ScoreRegex: `score:\s*([0-9.]+)`, ScoreUnit: "widgets"}
	m, err := buildManifest(dev, plat, "widget-bench", 1, tgt, "score: 42.5\n", "wall", "internal", true, "run-1")
	if err != nil {
		t.Fatal(err)
	}
	if m.NativeScore == nil {
		t.Fatal("NativeScore = nil, want 42.5")
	}
	if *m.NativeScore != 42.5 {
		t.Errorf("NativeScore = %v, want 42.5", *m.NativeScore)
	}
	if m.NativeScoreUnit != "widgets" {
		t.Errorf("NativeScoreUnit = %q, want widgets", m.NativeScoreUnit)
	}
	if m.RigbenchVersion != "" {
		t.Errorf("RigbenchVersion = %q, want empty - bundle.Writer.Seal stamps this, not buildManifest", m.RigbenchVersion)
	}
}

// A missing score must never silently become a recorded zero, or a silently
// absent field either - the run must fail outright so the gap is visible.
func TestBuildManifestRejectsMissingScore(t *testing.T) {
	dev, plat := testDevicePlatform()
	tgt := recipe.Target{ScoreRegex: `score:\s*([0-9.]+)`, ScoreUnit: "widgets"}
	_, err := buildManifest(dev, plat, "widget-bench", 1, tgt, "no numbers in this output\n", "wall", "internal", true, "run-1")
	if err == nil {
		t.Fatal("buildManifest() = nil error for output with no score; a missing score must be a failure, not a silent zero")
	}
}

func TestBuildManifestNoScoreExpected(t *testing.T) {
	dev, plat := testDevicePlatform()
	tgt := recipe.Target{} // no score_regex: this workload never emits one
	m, err := buildManifest(dev, plat, "probe", 1, tgt, "irrelevant output", "gpu-only", "internal", false, "run-1")
	if err != nil {
		t.Fatal(err)
	}
	if m.NativeScore != nil {
		t.Errorf("NativeScore = %v, want nil", *m.NativeScore)
	}
	if m.CacheWarmed {
		t.Error("CacheWarmed = true, want false (warm-up was skipped)")
	}
	if m.ShaderCacheState != "cold" {
		t.Errorf("ShaderCacheState = %q, want cold", m.ShaderCacheState)
	}
}

// --- sealPass ---

func TestSealPassProducesAVerifiableBundle(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "run-1")
	m := bundle.Manifest{RunID: "run-1", DeviceID: "d", PlatformID: "p", Workload: "w", Pass: 1}
	samples := []sensors.Sample{{TimeMs: 0, GPUPowerW: 10}, {TimeMs: 250, GPUPowerW: 11}}

	sealed, err := sealPass(dir, m, "stdout contents", samples, "", metrics.Metrics{})
	if err != nil {
		t.Fatal(err)
	}
	if sealed.BundleHash == "" {
		t.Fatal("sealed.BundleHash is empty")
	}
	if err := bundle.Verify(dir); err != nil {
		t.Fatalf("bundle.Verify() = %v, want nil", err)
	}
}

func TestSealPassIncludesFramesWhenCaptured(t *testing.T) {
	framesFile := filepath.Join(t.TempDir(), "frames.csv")
	if err := os.WriteFile(framesFile, []byte("frametime,elapsed\n1,1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "run-1")
	m := bundle.Manifest{RunID: "run-1"}

	sealed, err := sealPass(dir, m, "stdout", nil, framesFile, metrics.Metrics{})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := sealed.Files["frames.csv"]; !ok {
		t.Errorf("sealed manifest Files = %v, missing frames.csv", sealed.Files)
	}
}

func TestSealPassDetectsTamperAfterSeal(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "run-1")
	m := bundle.Manifest{RunID: "run-1"}
	if _, err := sealPass(dir, m, "stdout", nil, "", metrics.Metrics{}); err != nil {
		t.Fatal(err)
	}
	if err := bundle.Verify(dir); err != nil {
		t.Fatalf("bundle.Verify() before tampering = %v, want nil", err)
	}

	f, err := os.OpenFile(filepath.Join(dir, "sensors.csv"), os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString("corrupt\n"); err != nil {
		t.Fatal(err)
	}
	f.Close()

	if err := bundle.Verify(dir); err == nil {
		t.Fatal("bundle.Verify() = nil after tampering with sensors.csv; want an error")
	}
}
