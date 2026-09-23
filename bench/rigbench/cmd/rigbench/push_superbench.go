package main

import (
	"fmt"
	"strings"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/couchrig"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/store"
)

const superbenchToolPrefix = "superbench/"

// superbenchWorkloadID is the fixed workload/recipe id for rig's in-house
// benchmark (recipes/games/superbench.yaml).
const superbenchWorkloadID = "superbench"

// isSuperbenchRow reports whether m is a superbench row - EITHER its workload
// is superbench's fixed id, OR its capture_tool already claims the harness's
// "superbench/<build>" prefix. Checking both closes two different ways to
// dodge the gate: a workload-only check misses a foreign/forged capture_tool
// claiming "superbench/..." under some other workload id (already covered by
// the capture_tool half); a capture_tool-only check misses an operator who
// re-imports a superbench capture under `--format mangohud` - capture_tool
// becomes "mangohud" while Workload stays "superbench" - which is exactly
// how a build that never ran under the harness's own gate could otherwise
// reach couchrig.
func isSuperbenchRow(m bundle.Manifest) bool {
	return m.Workload == superbenchWorkloadID || strings.HasPrefix(m.CaptureTool, superbenchToolPrefix)
}

// superbenchBuildGate refuses a superbench row (per isSuperbenchRow) in two
// cases: its capture_tool does not actually prove it was captured by the
// superbench harness (no "superbench/<build>" prefix, or an empty build after
// it - e.g. a re-import under a different --format, or a bare "superbench/"),
// or its build is not in its recipe's validated_builds (spec §7.5). Every
// other row passes untouched. It fails closed in both cases: no verifiable
// capture_tool, or no recipe to check against, means refused, never allowed.
func superbenchBuildGate(m bundle.Manifest, recipes map[string]gamerecipe.GameRecipe, recipeDir string) error {
	if !isSuperbenchRow(m) {
		return nil
	}
	build, ok := strings.CutPrefix(m.CaptureTool, superbenchToolPrefix)
	if !ok || build == "" {
		return fmt.Errorf("superbench workload %s run %s: capture_tool %q was not captured by the superbench harness (want %s<build>) - refusing to trust an unverifiable build",
			m.Workload, m.RunID, m.CaptureTool, superbenchToolPrefix)
	}
	r, found := recipes[m.Workload]
	if !found {
		return fmt.Errorf("superbench bundle %s: no recipe %q to check validated_builds against (searched %s)", m.RunID, m.Workload, recipeDir)
	}
	if !r.BuildValidated(build) {
		return fmt.Errorf("superbench build %s is not in %s validated_builds %v - validate it on hardware first (spec §8.4)",
			build, r.ID, r.ValidatedBuilds)
	}
	return nil
}

// gateSuperbenchRows applies superbenchBuildGate to every pass of a workload.
// Recipes load lazily, only when a superbench row (per isSuperbenchRow) is
// present, so pushing other titles never depends on the recipe directory.
func gateSuperbenchRows(rows []store.Row, recipeDir string, load func() (map[string]gamerecipe.GameRecipe, error)) error {
	for _, r := range rows {
		if !isSuperbenchRow(r.Manifest) {
			continue
		}
		recipes, err := load()
		if err != nil {
			return fmt.Errorf("cannot load recipes to check superbench validated_builds: %w", err)
		}
		if err := superbenchBuildGate(r.Manifest, recipes, recipeDir); err != nil {
			return err
		}
	}
	return nil
}

// superbenchRefusal names one workload gateWorkloadsForSuperbench excluded,
// and why.
type superbenchRefusal struct {
	WorkloadID string
	Err        error
}

// gateWorkloadsForSuperbench applies the superbench validated-build gate to
// every workload's non-quarantined rows - the same st.SelectRuns +
// filterQuarantined path the per-workload publish loop uses - and returns the
// allowed subset plus the reason each refused workload was excluded.
//
// It is the ONE place this gate runs, called before BOTH the --baseline
// rig_index computation and the per-workload publish loop, so the two can
// never disagree about which workloads passed: an unvalidated superbench
// build kept out of what gets published is also kept out of what rig_index
// folds together, because both read the same filtered list this function
// returns rather than each re-deriving their own. With --baseline, push also
// runs it over the baseline device's rows and hands profile.Build only the
// workloads that pass on BOTH sides (profile.Build reads the baseline too).
//
// A workload whose rows cannot even be resolved (ambiguous population, no
// population at all, or a raw store failure) is left in the allowed set
// unchanged - those are not superbench gate failures, and the caller's own
// SelectRuns handling (the publish loop) or profile.Build already reports
// them appropriately. Only an actual gate refusal removes a workload here.
func gateWorkloadsForSuperbench(st *store.Store, devID, platID string, workloads []plan.Workload, q quarantine.Set, recipeDir string, load func() (map[string]gamerecipe.GameRecipe, error)) (allowed []plan.Workload, refused []superbenchRefusal) {
	allowed = make([]plan.Workload, 0, len(workloads))
	for _, wl := range workloads {
		rows, _, err := st.SelectRuns(devID, platID, wl.ID, wl.Filter())
		if err != nil {
			allowed = append(allowed, wl)
			continue
		}
		if gateErr := gateSuperbenchRows(filterQuarantined(rows, q), recipeDir, load); gateErr != nil {
			refused = append(refused, superbenchRefusal{WorkloadID: wl.ID, Err: gateErr})
			continue
		}
		allowed = append(allowed, wl)
	}
	return allowed, refused
}

// aggregateZones folds each zone's per-pass figures into one cross-pass value:
// the mean over the passes that measured it (frames summed); gpu_share is the
// mean over passes that reported it, null when none did. Zone order follows
// the first pass. nil for workloads without zones.
func aggregateZones(rows []store.Row) []couchrig.Zone {
	if len(rows) == 0 || len(rows[0].Metrics.Zones) == 0 {
		return nil
	}
	out := make([]couchrig.Zone, 0, len(rows[0].Metrics.Zones))
	for _, first := range rows[0].Metrics.Zones {
		z := couchrig.Zone{ID: first.ID, Name: first.Name}
		var n, gn int
		var fps, low, p99, gpu float64
		for _, r := range rows {
			for _, rz := range r.Metrics.Zones {
				if rz.ID != first.ID {
					continue
				}
				n++
				z.Frames += rz.Frames
				fps += rz.AvgFPS
				low += rz.Low1PctFPS
				p99 += rz.P99FrametimeMs
				if rz.GPUShare != nil {
					gn++
					gpu += *rz.GPUShare
				}
			}
		}
		z.AvgFPS, z.Low1PctFPS, z.P99FrametimeMs = fps/float64(n), low/float64(n), p99/float64(n)
		if gn > 0 {
			s := gpu / float64(gn)
			z.GPUShare = &s
		}
		out = append(out, z)
	}
	return out
}
