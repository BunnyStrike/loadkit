package profile

import (
	"errors"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/score"
	"github.com/bunnystrike/rigbench/internal/store"
)

func seed(t *testing.T) *store.Store {
	t.Helper()
	s, err := store.Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })

	add := func(dev, plat, wl string, pass int, fps float64) {
		m := bundle.Manifest{
			RunID:    dev + plat + wl + string(rune('0'+pass)),
			DeviceID: dev, PlatformID: plat, Workload: wl, Pass: pass,
			BundleHash: "h" + dev + wl + string(rune('0'+pass)),
			Primed:     true, CacheWarmed: true,
		}
		if err := s.RecordRun(m, metrics.Metrics{FPSAvg: fps, FPS1PercentLow: fps * 0.8, PacingMs: 1}); err != nil {
			t.Fatal(err)
		}
	}
	for p := 1; p <= 3; p++ {
		add("base", "linux", "blender", p, 60)
		add("fast", "linux", "blender", p, 120)
	}
	return s
}

// seedHashed is seed()'s sibling for tests that need to control bundle
// hashes directly (quarantine keys on hash, not on device/workload/pass), so
// it records exactly the rows the caller lists rather than the fixed
// base/fast fixture above.
func seedHashed(t *testing.T, dev, plat, wl string, hashes []string) *store.Store {
	t.Helper()
	s, err := store.Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })

	for i, h := range hashes {
		pass := i + 1
		m := bundle.Manifest{
			RunID:    dev + plat + wl + string(rune('0'+pass)),
			DeviceID: dev, PlatformID: plat, Workload: wl, Pass: pass,
			BundleHash: h,
			Primed:     true, CacheWarmed: true,
		}
		if err := s.RecordRun(m, metrics.Metrics{FPSAvg: 60, FPS1PercentLow: 48, PacingMs: 1}); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

func TestBaselineProfileScoresOneHundred(t *testing.T) {
	s := seed(t)
	p, err := Build(s, "base", "linux", "base", "linux", []plan.Workload{{ID: "blender"}}, score.Options{MaxSpreadPct: 5})
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(p.RigIndex-100) > 0.01 {
		t.Errorf("RigIndex = %v, want exactly 100 for the baseline against itself", p.RigIndex)
	}
	if p.ScoreModel != "rigindex@v0" {
		t.Errorf("ScoreModel = %q", p.ScoreModel)
	}
}

func TestFasterDeviceScoresAbove(t *testing.T) {
	s := seed(t)
	p, err := Build(s, "fast", "linux", "base", "linux", []plan.Workload{{ID: "blender"}}, score.Options{MaxSpreadPct: 5})
	if err != nil {
		t.Fatal(err)
	}
	// NOT ~200. RigIndex is the equal-weight geomean of the axes, and this
	// fixture gives both devices the same PacingMs, so Pacing ties at 100 while
	// Raster is 200: geomean(200, 100) = 141.4. Asserting ~200 here would be
	// asserting a misunderstanding of the composite.
	if p.RigIndex <= 120 {
		t.Errorf("RigIndex = %v, want ~141 (geomean of Raster 200 and Pacing 100)", p.RigIndex)
	}
	if p.BaselineDeviceID != "base" {
		t.Errorf("BaselineDeviceID = %q - a score is meaningless without naming its baseline", p.BaselineDeviceID)
	}
}

func TestEveryAggregateCarriesItsBundleHashes(t *testing.T) {
	s := seed(t)
	p, _ := Build(s, "fast", "linux", "base", "linux", []plan.Workload{{ID: "blender"}}, score.Options{MaxSpreadPct: 5})
	a := p.Aggregates["blender"]
	if len(a.BundleHashes) != 3 {
		t.Fatalf("BundleHashes = %v, want 3 - spec §B4 requires every figure to trace to evidence", a.BundleHashes)
	}
}

// TestBuildAppliesQuarantineAndRequiredPasses proves opts actually reaches
// score.Aggregate_ through Build: a quarantined bundle must be dropped from
// the aggregate it would otherwise contribute to, and the plan's pass count
// must be enforced as a floor, not just recorded.
func TestBuildAppliesQuarantineAndRequiredPasses(t *testing.T) {
	st := seedHashed(t, "dev", "plat", "alien-isolation", []string{"aa", "bb", "cc"})
	q := quarantine.NewForTest(map[string]quarantine.Entry{
		"bb": {Hash: "bb", Reason: "box collision", Source: "local"},
	})
	p, err := Build(st, "dev", "plat", "dev", "plat", []plan.Workload{{ID: "alien-isolation"}},
		score.Options{MaxSpreadPct: 5, RequiredPasses: 3, Quarantine: q})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	a := p.Aggregates["alien-isolation"]
	if a.NPasses != 2 {
		t.Errorf("NPasses = %d, want 2 after quarantine", a.NPasses)
	}
	if a.Valid {
		t.Error("2 contributing passes must not satisfy a 3-pass plan")
	}
	if len(a.Excluded) != 1 {
		t.Errorf("Excluded = %+v, want the quarantined pass reported", a.Excluded)
	}
}

// seedTwoPopulations records two comparable-population groups for the same
// device/platform/workload - 3 passes at 4K and 3 at 1440p, all warm and
// primed - so an unconstrained Build call has no basis to pick one over the
// other. This is the shape store.SelectRuns was built to refuse on, and it
// is also the shape a real corpus hits: the Steam Machine's alien-isolation
// passes span exactly this kind of split.
func seedTwoPopulations(t *testing.T) *store.Store {
	t.Helper()
	s, err := store.Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })

	add := func(prefix, resolution string) {
		for i := 0; i < 3; i++ {
			runID := prefix + string(rune('a'+i))
			m := bundle.Manifest{
				RunID:       runID,
				DeviceID:    "dev",
				PlatformID:  "plat",
				Workload:    "alien-isolation",
				Pass:        i + 1,
				BundleHash:  runID + "-hash",
				Settings:    map[string]string{"resolution": resolution},
				Primed:      true,
				CacheWarmed: true,
			}
			if err := s.RecordRun(m, metrics.Metrics{FPSAvg: 60}); err != nil {
				t.Fatal(err)
			}
		}
	}
	add("4k", "3840x2160")
	add("hd", "2560x1440")
	return s
}

// TestBuildRefusesAnAmbiguousWorkload covers the propagation path Task 3's
// review flagged as untested: AmbiguousPopulationError was only exercised
// inside the store package, never through the profile.Build call site that a
// real corpus actually hits. The Steam Machine's alien-isolation passes span
// three populations, so an unconstrained workload here is not a contrived
// edge case - it is exactly what `rigbench score` sees against that corpus,
// and it must hard-fail rather than silently pool incomparable passes into
// one number.
func TestBuildRefusesAnAmbiguousWorkload(t *testing.T) {
	st := seedTwoPopulations(t)

	_, err := Build(st, "dev", "plat", "dev", "plat",
		[]plan.Workload{{ID: "alien-isolation"}}, score.Options{MaxSpreadPct: 5})
	var amb *store.AmbiguousPopulationError
	if !errors.As(err, &amb) {
		t.Fatalf("an unconstrained workload over 2 populations must refuse, got %v", err)
	}
}

// TestBuildScoresTheConstrainedPopulation is TestBuildRefusesAnAmbiguousWorkload's
// counterpart: once the plan names which population it means, Build must
// select exactly that one - not the other, not both pooled together - and
// score only the 3 passes that match.
func TestBuildScoresTheConstrainedPopulation(t *testing.T) {
	st := seedTwoPopulations(t)

	p, err := Build(st, "dev", "plat", "dev", "plat",
		[]plan.Workload{{ID: "alien-isolation", Settings: map[string]string{"resolution": "3840x2160"}}},
		score.Options{MaxSpreadPct: 5, RequiredPasses: 3})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	a := p.Aggregates["alien-isolation"]
	if a.NPasses != 3 {
		t.Errorf("NPasses = %d, want only the 3 matching passes", a.NPasses)
	}
	if !a.Valid {
		t.Errorf("want valid, got: %s", a.InvalidReason)
	}
}

// TestBuildWrapsAmbiguousBaselineError is item 4's fix-wave regression test.
// Before this fix, an AmbiguousPopulationError raised by the BASELINE query
// (profile.go's second SelectRuns call) read identically to one raised by
// the device-under-test query: push's "rig_index omitted: workload W has N
// comparable populations" warning told the operator to go look at THEIR
// index, when the actual ambiguity was in the baseline's.
//
// The fix wraps the baseline error with fmt.Errorf("baseline %s/%s: %w",
// ...), and this test exercises the two things that wrap must get right:
//  1. errors.As must still match *store.AmbiguousPopulationError through the
//     wrap - push.go:199 and runs.go:345 both type-switch on exactly that,
//     and if the match broke, an ambiguous baseline would flip from "warn
//     and omit rig_index" to "abort the whole push" / "500 instead of a
//     clean refusal", which is a real regression, not a cosmetic one.
//  2. the message must actually name the baseline device/platform, or the
//     wrap is decoration that doesn't fix the confusion it exists to fix.
func TestBuildWrapsAmbiguousBaselineError(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })

	add := func(dev, prefix, resolution string) {
		for i := 0; i < 3; i++ {
			runID := dev + prefix + string(rune('a'+i))
			m := bundle.Manifest{
				RunID:       runID,
				DeviceID:    dev,
				PlatformID:  "plat",
				Workload:    "alien-isolation",
				Pass:        i + 1,
				BundleHash:  runID + "-hash",
				Settings:    map[string]string{"resolution": resolution},
				Primed:      true,
				CacheWarmed: true,
			}
			if err := st.RecordRun(m, metrics.Metrics{FPSAvg: 60}); err != nil {
				t.Fatal(err)
			}
		}
	}
	// Device under test: ONE population - unambiguous on its own.
	add("dev", "d4k", "3840x2160")
	// Baseline: a DIFFERENT device with TWO populations - ambiguous.
	add("ref", "r4k", "3840x2160")
	add("ref", "rhd", "2560x1440")

	_, err = Build(st, "dev", "plat", "ref", "plat",
		[]plan.Workload{{ID: "alien-isolation"}}, score.Options{MaxSpreadPct: 5})

	var amb *store.AmbiguousPopulationError
	if !errors.As(err, &amb) {
		t.Fatalf("errors.As must still match *store.AmbiguousPopulationError through the baseline wrap, got %v", err)
	}
	if !strings.Contains(err.Error(), "baseline ref/plat") {
		t.Errorf("error = %q, want it to name the baseline device/platform (ref/plat) - "+
			"otherwise the operator inspects the device-under-test's index and finds nothing wrong", err.Error())
	}
}

// The message an operator actually sees after an OS update shifted their
// platform id. "no runs" alone is indistinguishable from an empty index.
func TestBuildNoRunsErrorNamesTheIdsTheStoreDoesHold(t *testing.T) {
	st := seedTwoPopulations(t) // records runs under device "dev" / platform "plat"
	defer st.Close()

	_, err := Build(st, "dev", "SOME-OTHER-PLATFORM", "dev", "SOME-OTHER-PLATFORM",
		[]plan.Workload{{ID: "alien-isolation"}}, score.Options{MaxSpreadPct: 5})
	if err == nil {
		t.Fatal("want an error for a platform with no runs")
	}
	msg := err.Error()
	for _, want := range []string{"dev", "plat", "--device", "--platform"} {
		if !strings.Contains(msg, want) {
			t.Errorf("message must name what the store DOES hold and how to select it; missing %q:\n%s", want, msg)
		}
	}
}

func TestBuildNoRunsErrorStaysPlainOnAnEmptyStore(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "empty.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	_, err = Build(st, "dev", "plat", "dev", "plat",
		[]plan.Workload{{ID: "alien-isolation"}}, score.Options{MaxSpreadPct: 5})
	if err == nil {
		t.Fatal("want an error for an empty store")
	}
	if strings.Contains(err.Error(), "the index holds runs for") {
		t.Errorf("an empty index must keep the plain wording, not list nothing:\n%s", err.Error())
	}
}
