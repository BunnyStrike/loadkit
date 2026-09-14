package plan

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/schema"
)

// TestSealPassWritesSchemaValidMetricsJSON is the regression test for the
// bug this task fixes: metrics were computed in memory and handed straight
// to the SQLite index, never written into the bundle itself. That makes
// `rigbench index` (which rebuilds the index FROM bundles) impossible, and
// contradicts store.go's own doc comment that the index "may be rebuilt
// from [bundles] at any time". This test asserts metrics.json is sealed,
// schema-valid, round-trips without data loss, and that adding it does not
// break bundle.Verify.
func TestSealPassWritesSchemaValidMetricsJSON(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "run1")
	m := bundle.Manifest{RunID: "r1", Workload: "blender-monster", Pass: 1}
	mt := metrics.Metrics{FrameCount: 100, FPSAvg: 60, FPS1PercentLow: 48}

	sealed, err := sealPass(dir, m, "stdout", nil, "", mt)
	if err != nil {
		t.Fatal(err)
	}

	if _, ok := sealed.Files["metrics.json"]; !ok {
		t.Fatalf("metrics.json not in Files: %v", sealed.Files)
	}

	raw, err := os.ReadFile(filepath.Join(dir, "metrics.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.ValidateMetrics(raw); err != nil {
		t.Fatalf("sealed metrics.json fails its own schema: %v", err)
	}

	var got metrics.Metrics
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got.FPSAvg != 60 || got.FPS1PercentLow != 48 || got.FrameCount != 100 {
		t.Fatalf("round-trip lost data: %+v", got)
	}

	// The whole point: the bundle must still verify with the new file in it.
	if err := bundle.Verify(dir); err != nil {
		t.Fatalf("bundle with metrics.json fails Verify: %v", err)
	}
}
