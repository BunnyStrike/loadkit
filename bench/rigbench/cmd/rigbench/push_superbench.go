package main

import (
	"fmt"
	"strings"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/couchrig"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/store"
)

const superbenchToolPrefix = "superbench/"

// superbenchBuildGate refuses a superbench bundle (capture_tool
// "superbench/<build>") whose build is not in its recipe's validated_builds
// (superbench spec §7.5). Every other bundle passes untouched. It fails
// closed: no recipe to check against means refused, never allowed.
func superbenchBuildGate(m bundle.Manifest, recipes map[string]gamerecipe.GameRecipe) error {
	build, ok := strings.CutPrefix(m.CaptureTool, superbenchToolPrefix)
	if !ok {
		return nil
	}
	r, found := recipes[m.Workload]
	if !found {
		return fmt.Errorf("superbench bundle %s: no recipe %q to check validated_builds against", m.RunID, m.Workload)
	}
	if !r.BuildValidated(build) {
		return fmt.Errorf("superbench build %s is not in %s validated_builds %v - validate it on hardware first (spec §8.4)",
			build, r.ID, r.ValidatedBuilds)
	}
	return nil
}

// gateSuperbenchRows applies superbenchBuildGate to every pass of a workload.
// Recipes load lazily, only when a superbench row is present, so pushing other
// titles never depends on the recipe directory.
func gateSuperbenchRows(rows []store.Row, load func() (map[string]gamerecipe.GameRecipe, error)) error {
	for _, r := range rows {
		if !strings.HasPrefix(r.Manifest.CaptureTool, superbenchToolPrefix) {
			continue
		}
		recipes, err := load()
		if err != nil {
			return fmt.Errorf("cannot load recipes to check superbench validated_builds: %w", err)
		}
		if err := superbenchBuildGate(r.Manifest, recipes); err != nil {
			return err
		}
	}
	return nil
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
