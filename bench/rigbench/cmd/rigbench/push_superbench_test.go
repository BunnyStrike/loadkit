package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/couchrig"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/store"
)

const testRecipeDir = "recipes/games"

func TestSuperbenchBuildGate(t *testing.T) {
	recipes := map[string]gamerecipe.GameRecipe{"superbench": {ID: "superbench", ValidatedBuilds: []string{"9f3c2a1"}}}
	cases := []struct {
		name string
		m    bundle.Manifest
		want string // "" = allowed
	}{
		{"other titles untouched", bundle.Manifest{Workload: "metro-exodus", CaptureTool: "metro-exodus"}, ""},
		{"validated build", bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/9f3c2a1"}, ""},
		{"unvalidated build refused", bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/deadbee"}, "not in"},
		{"dev build refused", bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/dev"}, "not in"},
		{"no recipe fails closed", bundle.Manifest{Workload: "superbench-x", CaptureTool: "superbench/9f3c2a1"}, "no recipe"},
		{"no recipe names the searched dir", bundle.Manifest{Workload: "superbench-x", CaptureTool: "superbench/9f3c2a1"}, "searched " + testRecipeDir},
		// A superbench workload re-imported under a different --format (e.g.
		// --format mangohud) keeps Workload=="superbench" but loses the
		// "superbench/<build>" capture_tool - a capture_tool-only check would
		// let this slip past the gate entirely.
		{"mangohud reimport of a superbench workload is refused", bundle.Manifest{Workload: "superbench", CaptureTool: "mangohud"}, "not captured by the superbench harness"},
		{"empty build after the prefix is refused", bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/"}, "not captured by the superbench harness"},
	}
	for _, c := range cases {
		err := superbenchBuildGate(c.m, recipes, testRecipeDir)
		if c.want == "" && err != nil {
			t.Errorf("%s: refused: %v", c.name, err)
		}
		if c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)) {
			t.Errorf("%s: err = %v, want one containing %q", c.name, err, c.want)
		}
	}
}

func TestGateSuperbenchRowsChecksEveryPassAndLoadsRecipesLazily(t *testing.T) {
	loads := 0
	load := func() (map[string]gamerecipe.GameRecipe, error) {
		loads++
		return map[string]gamerecipe.GameRecipe{"superbench": {ID: "superbench", ValidatedBuilds: []string{"9f3c2a1"}}}, nil
	}
	other := []store.Row{{Manifest: bundle.Manifest{Workload: "metro-exodus", CaptureTool: "metro-exodus"}}}
	if err := gateSuperbenchRows(other, testRecipeDir, load); err != nil || loads != 0 {
		t.Errorf("non-superbench rows: err %v, recipe loads %d (want nil, 0)", err, loads)
	}
	mixed := []store.Row{
		{Manifest: bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/9f3c2a1"}},
		{Manifest: bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/deadbee"}},
	}
	if err := gateSuperbenchRows(mixed, testRecipeDir, load); err == nil {
		t.Error("a workload with one unvalidated pass was allowed")
	}
	// A row that dodges the capture_tool-prefix check by workload alone (see
	// isSuperbenchRow) must still trigger a (lazy) recipe load and get gated.
	viaWorkloadOnly := []store.Row{{Manifest: bundle.Manifest{Workload: "superbench", CaptureTool: "mangohud"}}}
	loadsBefore := loads
	if err := gateSuperbenchRows(viaWorkloadOnly, testRecipeDir, load); err == nil {
		t.Error("a superbench workload captured by mangohud was allowed")
	} else if !strings.Contains(err.Error(), "not captured by the superbench harness") {
		t.Errorf("err = %v, want one naming the missing harness capture", err)
	}
	if loads == loadsBefore {
		t.Error("workload-only detection did not trigger a recipe load")
	}
	broken := func() (map[string]gamerecipe.GameRecipe, error) { return nil, errors.New("boom") }
	if err := gateSuperbenchRows(mixed[:1], testRecipeDir, broken); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Errorf("recipe load failure: err = %v, want refusal naming it", err)
	}
}

func TestGateWorkloadsForSuperbenchReturnsAllowedSubsetAndRefusalReasons(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	rec := func(workload, tool, hash string) {
		m := bundle.Manifest{
			RunID: workload + "-" + hash, DeviceID: "d", PlatformID: "p", Workload: workload,
			Pass: 1, BundleHash: hash, CaptureTool: tool, Primed: true, CacheWarmed: true,
		}
		if err := st.RecordRun(m, metrics.Metrics{FPSAvg: 60, FPS1PercentLow: 50, PacingMs: 1}); err != nil {
			t.Fatal(err)
		}
	}
	rec("superbench", "superbench/deadbee", "h1sb")
	rec("metro-exodus", "metro-exodus", "h1me")

	load := func() (map[string]gamerecipe.GameRecipe, error) {
		return map[string]gamerecipe.GameRecipe{"superbench": {ID: "superbench", ValidatedBuilds: []string{"9f3c2a1"}}}, nil
	}
	workloads := []plan.Workload{{ID: "superbench"}, {ID: "metro-exodus"}}

	allowed, refused := gateWorkloadsForSuperbench(st, "d", "p", workloads, quarantine.Set{}, testRecipeDir, load)

	if len(allowed) != 1 || allowed[0].ID != "metro-exodus" {
		t.Errorf("allowed = %+v, want only metro-exodus", allowed)
	}
	if len(refused) != 1 || refused[0].WorkloadID != "superbench" {
		t.Fatalf("refused = %+v, want one entry naming superbench", refused)
	}
	if !strings.Contains(refused[0].Err.Error(), "not in") {
		t.Errorf("refused[0].Err = %v, want a reason naming the failed validated_builds check", refused[0].Err)
	}

	// A workload with no runs at all is not a superbench gate refusal - it is
	// left in the allowed set for the caller's own SelectRuns/profile.Build
	// handling to report.
	allowed2, refused2 := gateWorkloadsForSuperbench(st, "d", "p", []plan.Workload{{ID: "unindexed"}}, quarantine.Set{}, testRecipeDir, load)
	if len(allowed2) != 1 || allowed2[0].ID != "unindexed" || len(refused2) != 0 {
		t.Errorf("allowed = %+v, refused = %+v, want the unindexed workload left in allowed, unrefused", allowed2, refused2)
	}
}

func TestAggregateZones(t *testing.T) {
	share := 0.5
	row := func(fps, low, p99 float64, frames int, gpu *float64) store.Row {
		return store.Row{Metrics: metrics.Metrics{Zones: []metrics.Zone{{ID: "geometry", Name: "Geometry", Frames: frames, AvgFPS: fps, Low1PctFPS: low, P99FrametimeMs: p99, GPUShare: gpu}}}}
	}
	z := aggregateZones([]store.Row{row(100, 80, 14, 1000, &share), row(110, 90, 12, 1100, nil)})
	if len(z) != 1 {
		t.Fatalf("zones = %+v", z)
	}
	g := z[0]
	if g.ID != "geometry" || g.Name != "Geometry" || g.Frames != 2100 || g.AvgFPS != 105 || g.Low1PctFPS != 85 || g.P99FrametimeMs != 13 {
		t.Errorf("aggregate = %+v, want means over passes and summed frames", g)
	}
	if g.GPUShare == nil || *g.GPUShare != 0.5 {
		t.Errorf("gpu_share = %v, want the mean over passes that reported it", g.GPUShare)
	}
	if aggregateZones([]store.Row{{}}) != nil {
		t.Error("a workload without zones must push no zones")
	}
}

// seedSuperbenchBaselineStore: device dev/plat ran a VALIDATED superbench
// build; baseline ref/plat ran only the unvalidated dev build, at half the
// fps. alien-isolation is identical on both, so a rig_index built only from
// gated workloads is exactly the alien-isolation-only index.
func seedSuperbenchBaselineStore(t *testing.T) (storePath, recipeDir string) {
	t.Helper()
	storePath = filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(storePath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	add := func(dev, workload, tool, res, preset string, fps float64) {
		for i := 0; i < 3; i++ {
			if err := st.RecordRun(bundle.Manifest{
				RunID: fmt.Sprintf("%s-%s-%d", dev, workload, i), DeviceID: dev, PlatformID: "plat",
				Workload: workload, Pass: i + 1, BundleHash: fmt.Sprintf("%s%s%060d", dev[:1], workload[:1], i),
				CaptureSource: "benchmark", CaptureTool: tool, Primed: true, CacheWarmed: true,
				Settings: map[string]string{"resolution": res, "preset": preset},
			}, metrics.Metrics{FrameCount: 100, FPSAvg: fps, FPS1PercentLow: fps * 0.9}); err != nil {
				t.Fatal(err)
			}
		}
	}
	add("dev", "superbench", "superbench/9f3c2a1", "2560x1440", "high", 100)
	add("ref", "superbench", "superbench/dev", "2560x1440", "high", 50)
	add("dev", "alien-isolation", "mangohud", "3840x2160", "Ultra", 100)
	add("ref", "alien-isolation", "mangohud", "3840x2160", "Ultra", 100)

	recipeDir = t.TempDir()
	yaml := "id: superbench\nkind: standalone_benchmark\nresult_format: superbench\nvalidated_builds: [\"9f3c2a1\"]\n" +
		"platforms:\n  linux:\n    exec_path: \"{home}/superbench/superbench.x86_64\"\n    install_dir: \"{home}/superbench\"\n    process_name: superbench.x86_64\n"
	if err := os.WriteFile(filepath.Join(recipeDir, "superbench.yaml"), []byte(yaml), 0o644); err != nil {
		t.Fatal(err)
	}
	return storePath, recipeDir
}

// F3 (final review): an unvalidated superbench build on the BASELINE device
// must not feed rig_index. The device's own validated aggregate still
// publishes - only the profile.Build input is baseline-gated.
func TestPushBaselineUnvalidatedSuperbenchIsKeptOutOfRigIndex(t *testing.T) {
	storePath, recipeDir := seedSuperbenchBaselineStore(t)
	push := func(workloads string) (couchrig.Payload, string) {
		stdout, stderr := capturePushOutput(t, func() {
			runPush([]string{
				"--store", storePath, "--recipes", recipeDir,
				"--workloads", workloads,
				"--baseline", "ref", "--baseline-platform", "plat",
				"--dry-run", "--device", "dev", "--platform", "plat",
			})
		})
		var p couchrig.Payload
		if err := json.Unmarshal([]byte(stdout), &p); err != nil {
			t.Fatalf("dry-run payload is not valid JSON: %v\nstdout:\n%s\nstderr:\n%s", err, stdout, stderr)
		}
		return p, stderr
	}
	want, _ := push("alien-isolation")
	got, stderr := push("superbench,alien-isolation")

	if want.Profile.RigIndex == nil || got.Profile.RigIndex == nil {
		t.Fatalf("rig_index absent: alien-only %v, both %v\nstderr:\n%s", want.Profile.RigIndex, got.Profile.RigIndex, stderr)
	}
	if *got.Profile.RigIndex != *want.Profile.RigIndex {
		t.Errorf("rig_index = %v, want %v (the baseline's unvalidated superbench/dev rows must not fold in)",
			*got.Profile.RigIndex, *want.Profile.RigIndex)
	}
	if _, ok := got.Profile.Aggregates["superbench"]; !ok {
		t.Errorf("the device's own validated superbench aggregate must still publish:\n%+v", got.Profile.Aggregates)
	}
	if n := strings.Count(stderr, "rig_index"); n != 1 || !strings.Contains(stderr, "baseline ref/plat") || !strings.Contains(stderr, "superbench") {
		t.Errorf("want exactly one warning naming superbench and baseline ref/plat, got:\n%s", stderr)
	}
}
