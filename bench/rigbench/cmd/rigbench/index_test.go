package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/store"
)

// sealTestBundle writes a minimal sealed bundle with a metrics.json, so these
// tests do not depend on a capture adapter.
func sealTestBundle(t *testing.T, dir, runID string, mt metrics.Metrics) {
	t.Helper()
	w, err := bundle.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Add("stdout.txt", strings.NewReader("ok\n")); err != nil {
		t.Fatal(err)
	}
	if err := addMetricsForTest(w, mt); err != nil {
		t.Fatal(err)
	}
	w.SetManifest(bundle.Manifest{
		RunID: runID, DeviceID: "devA", PlatformID: "platA",
		Workload: "blender-monster", Pass: 1,
		Primed: true, CacheWarmed: true,
	})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}
}

func TestIndexRecordsSealedBundle(t *testing.T) {
	root := t.TempDir()
	bdir := filepath.Join(root, "b1")
	sealTestBundle(t, bdir, "run-1", metrics.Metrics{FrameCount: 10, FPSAvg: 60, FPS1PercentLow: 48})
	sp := filepath.Join(root, "index.sqlite")

	if code := runIndex([]string{"--store", sp, bdir}); code != 0 {
		t.Fatalf("runIndex = %d, want 0", code)
	}

	st, err := store.Open(sp)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, err := st.All()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Manifest.RunID != "run-1" || rows[0].Metrics.FPSAvg != 60 {
		t.Fatalf("indexed rows = %+v, want one run-1 with fps_avg 60", rows)
	}
}

func TestIndexIsIdempotent(t *testing.T) {
	root := t.TempDir()
	bdir := filepath.Join(root, "b1")
	sealTestBundle(t, bdir, "run-1", metrics.Metrics{FrameCount: 10, FPSAvg: 60, FPS1PercentLow: 48})
	sp := filepath.Join(root, "index.sqlite")

	for i := 0; i < 2; i++ {
		if code := runIndex([]string{"--store", sp, bdir}); code != 0 {
			t.Fatalf("pass %d: runIndex = %d, want 0", i, code)
		}
	}

	st, _ := store.Open(sp)
	defer st.Close()
	rows, _ := st.All()
	if len(rows) != 1 {
		t.Fatalf("re-indexing produced %d rows, want 1 (RecordRun upserts on run_id)", len(rows))
	}
}

func TestIndexRefusesTamperedBundle(t *testing.T) {
	root := t.TempDir()
	bdir := filepath.Join(root, "b1")
	sealTestBundle(t, bdir, "run-1", metrics.Metrics{FrameCount: 10, FPSAvg: 60, FPS1PercentLow: 48})
	tamper(t, filepath.Join(bdir, "stdout.txt"), "not ok\n")

	sp := filepath.Join(root, "index.sqlite")
	if code := runIndex([]string{"--store", sp, bdir}); code == 0 {
		t.Fatal("runIndex accepted a tampered bundle; an unverifiable bundle must never be indexed")
	}

	st, _ := store.Open(sp)
	defer st.Close()
	rows, _ := st.All()
	if len(rows) != 0 {
		t.Fatalf("tampered bundle was indexed anyway: %+v", rows)
	}
}

func TestIndexRefusesBundleWithFramesButNoMetrics(t *testing.T) {
	// A pre-Task-1 capture bundle: frames.csv present, metrics.json absent.
	// Metrics CANNOT be recomputed - frames.csv is the raw adapter format and
	// the manifest does not say which adapter wrote it. Refuse loudly; do not
	// index it with zeroed metrics, which would read as a real 0 fps result.
	root := t.TempDir()
	bdir := filepath.Join(root, "b1")
	w, _ := bundle.New(bdir)
	_ = w.Add("frames.csv", strings.NewReader("fps\n60\n"))
	w.SetManifest(bundle.Manifest{RunID: "run-old", DeviceID: "d", PlatformID: "p", Workload: "w", Pass: 1})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}

	sp := filepath.Join(root, "index.sqlite")
	if code := runIndex([]string{"--store", sp, bdir}); code == 0 {
		t.Fatal("runIndex accepted a capture bundle with no metrics.json; it must refuse rather than record zeros")
	}
}

func TestIndexAcceptsSyntheticBundleWithoutMetrics(t *testing.T) {
	// A synthetic workload (7zip/blender/y-cruncher) legitimately has no frames
	// and no metrics - the original run recorded metrics.Metrics{} too. Zero
	// here is FAITHFUL, not fabricated, so this must be indexed, not refused.
	root := t.TempDir()
	bdir := filepath.Join(root, "b1")
	w, _ := bundle.New(bdir)
	_ = w.Add("stdout.txt", strings.NewReader("ok\n"))
	score := 42.0
	w.SetManifest(bundle.Manifest{
		RunID: "run-syn", DeviceID: "d", PlatformID: "p", Workload: "7zip", Pass: 1,
		NativeScore: &score, NativeScoreUnit: "mips",
	})
	if _, err := w.Seal(); err != nil {
		t.Fatal(err)
	}

	sp := filepath.Join(root, "index.sqlite")
	if code := runIndex([]string{"--store", sp, bdir}); code != 0 {
		t.Fatalf("runIndex = %d, want 0 for a synthetic bundle", code)
	}
}

func addMetricsForTest(w *bundle.Writer, mt metrics.Metrics) error {
	raw, err := json.Marshal(mt)
	if err != nil {
		return err
	}
	return w.Add("metrics.json", bytes.NewReader(raw))
}

func tamper(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
