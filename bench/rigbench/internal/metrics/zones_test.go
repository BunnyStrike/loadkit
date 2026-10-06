package metrics

import (
	"math"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capture"
)

func TestComputeZones(t *testing.T) {
	frames := []capture.Frame{
		{TimeMs: 10, FrametimeMs: 10}, {TimeMs: 20, FrametimeMs: 10}, {TimeMs: 30, FrametimeMs: 10},
		{TimeMs: 60, FrametimeMs: 30}, {TimeMs: 65, FrametimeMs: 5}, {TimeMs: 85, FrametimeMs: 20},
	}
	labels := []string{"a", "a", "a", "a", "transition", "b"}
	gpu := []float64{5, 5, 5, 5, 1, 4}
	spans := []ZoneSpan{{ID: "a", Name: "A", TStartMs: 0, TEndMs: 62}, {ID: "b", Name: "B", TStartMs: 70, TEndMs: 90}, {ID: "c", Name: "C", TStartMs: 90, TEndMs: 95}}

	z := ComputeZones(frames, labels, gpu, spans)
	if len(z) != 3 {
		t.Fatalf("len = %d, want one per span", len(z))
	}
	a := z[0]
	if a.ID != "a" || a.Name != "A" || a.TEndMs != 62 || a.Frames != 4 {
		t.Errorf("zone a identity/frames = %+v", a)
	}
	if want := 1000.0 * 4 / 60; math.Abs(a.AvgFPS-want) > 1e-9 {
		t.Errorf("a.AvgFPS = %v, want %v (1000*frames/sum, transition excluded)", a.AvgFPS, want)
	}
	sorted := sortedCopy([]float64{10, 10, 10, 30})
	if a.P99FrametimeMs != percentile(sorted, 99) {
		t.Errorf("a.P99 = %v, want percentile(...,99) = %v", a.P99FrametimeMs, percentile(sorted, 99))
	}
	if want := 1000 / meanSlowest(sorted, 0.01); a.Low1PctFPS != want {
		t.Errorf("a.Low1PctFPS = %v, want %v (Compute's definition)", a.Low1PctFPS, want)
	}
	if a.GPUMsAvg == nil || *a.GPUMsAvg != 5 || a.GPUShare == nil || math.Abs(*a.GPUShare-5.0/15.0) > 1e-9 {
		t.Errorf("a gpu = %v / %v, want 5 / 0.333", a.GPUMsAvg, a.GPUShare)
	}
	if z[1].Frames != 1 || z[1].AvgFPS != 50 {
		t.Errorf("zone b = %+v", z[1])
	}
	if c := z[2]; c.Frames != 0 || c.AvgFPS != 0 || c.GPUMsAvg != nil {
		t.Errorf("empty zone c = %+v, want zero figures and null gpu", c)
	}
}

func TestComputeZonesWithoutGPUIsNull(t *testing.T) {
	z := ComputeZones([]capture.Frame{{TimeMs: 10, FrametimeMs: 10}}, []string{"a"}, nil, []ZoneSpan{{ID: "a"}})
	if z[0].GPUMsAvg != nil || z[0].GPUShare != nil {
		t.Errorf("gpu figures = %v/%v, want null when the driver gave no GPU time", z[0].GPUMsAvg, z[0].GPUShare)
	}
}
