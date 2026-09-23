package schema_test

import (
	"encoding/json"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/schema"
)

func TestMetricsWithZonesValidatesAgainstSchema(t *testing.T) {
	m := metrics.Compute(capture.Trace{Frames: []capture.Frame{{TimeMs: 0, FrametimeMs: 16.6}, {TimeMs: 16.6, FrametimeMs: 16.6}}})
	m.Zones = metrics.ComputeZones(
		[]capture.Frame{{TimeMs: 10, FrametimeMs: 10}, {TimeMs: 20, FrametimeMs: 10}},
		[]string{"geometry", "lights"}, nil,
		[]metrics.ZoneSpan{{ID: "geometry", Name: "Geometry", TStartMs: 0, TEndMs: 15}, {ID: "lights", Name: "Lights", TStartMs: 15, TEndMs: 25}})
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateMetrics(b); err != nil {
		t.Fatalf("ValidateMetrics(metrics with zones) = %v", err)
	}
}

func TestMetricsZoneRejectsUnknownProperty(t *testing.T) {
	doc := []byte(`{"frame_count":1,"fps_avg":60,"fps_1pct_low":60,"zones":[{"id":"a","name":"A","t_start_ms":0,"t_end_ms":1,"frames":1,"avg_fps":60,"low_1pct_fps":60,"low_01pct_fps":60,"p99_frametime_ms":16,"gpu_ms_avg":null,"gpu_share":null,"bonus":1}]}`)
	if err := schema.ValidateMetrics(doc); err == nil {
		t.Fatal("a zone with an unknown property validated; the zone item must be closed")
	}
}
