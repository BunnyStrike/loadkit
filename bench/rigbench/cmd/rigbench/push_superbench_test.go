package main

import (
	"errors"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/store"
)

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
	}
	for _, c := range cases {
		err := superbenchBuildGate(c.m, recipes)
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
	if err := gateSuperbenchRows(other, load); err != nil || loads != 0 {
		t.Errorf("non-superbench rows: err %v, recipe loads %d (want nil, 0)", err, loads)
	}
	mixed := []store.Row{
		{Manifest: bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/9f3c2a1"}},
		{Manifest: bundle.Manifest{Workload: "superbench", CaptureTool: "superbench/deadbee"}},
	}
	if err := gateSuperbenchRows(mixed, load); err == nil {
		t.Error("a workload with one unvalidated pass was allowed")
	}
	broken := func() (map[string]gamerecipe.GameRecipe, error) { return nil, errors.New("boom") }
	if err := gateSuperbenchRows(mixed[:1], broken); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Errorf("recipe load failure: err = %v, want refusal naming it", err)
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
