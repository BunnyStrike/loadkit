package capture

import (
	"os"
	"strings"
	"testing"
)

// TestMangoHudKeepsTelemetryColumns: the per-frame cpu_temp / gpu_temp /
// gpu_power / gpu_core_clock / gpu_load / cpu_load columns are the only
// power+thermal evidence a hand-captured MangoHud log carries. They must
// survive parsing so a run record can summarise them instead of leaving
// telemetry null.
func TestMangoHudKeepsTelemetryColumns(t *testing.T) {
	f, err := os.Open("../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv")
	if err != nil {
		t.Skip("real fixture not present")
	}
	defer f.Close()
	tr, err := NewMangoHud().Parse(f)
	if err != nil {
		t.Fatal(err)
	}
	for _, col := range []string{"cpu_temp", "gpu_temp", "gpu_power", "gpu_core_clock", "gpu_load", "cpu_load"} {
		vals, ok := tr.Extra[col]
		if !ok {
			t.Fatalf("Extra[%q] missing; have %v", col, keys(tr.Extra))
		}
		if len(vals) != len(tr.Frames) {
			t.Fatalf("Extra[%q] has %d values for %d frames - one value per parsed row is the contract", col, len(vals), len(tr.Frames))
		}
	}
	// First data row of the real capture, read off the fixture by column:
	// cpu_temp 70, gpu_temp 53, gpu_power 20 (the 2.30842 two columns earlier
	// is gpu_vram_used - an earlier draft of this test misread the header).
	if tr.Extra["cpu_temp"][0] != 70 || tr.Extra["gpu_temp"][0] != 53 {
		t.Fatalf("first-row temps = cpu %v gpu %v, want 70 / 53", tr.Extra["cpu_temp"][0], tr.Extra["gpu_temp"][0])
	}
	if got := tr.Extra["gpu_power"][0]; got != 20 {
		t.Fatalf("first-row gpu_power = %v, want 20", got)
	}
}

func TestMangoHudWithoutTelemetryColumnsHasNoExtra(t *testing.T) {
	// A minimal frametime/elapsed-only log must not grow fabricated
	// telemetry columns.
	src := "fps,frametime,elapsed\n60,16.6,16600000\n60,16.7,33300000\n"
	tr, err := NewMangoHud().Parse(strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	if len(tr.Extra) != 0 {
		t.Fatalf("Extra should be empty for a log with no telemetry columns, got %v", keys(tr.Extra))
	}
}

func keys(m map[string][]float64) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
