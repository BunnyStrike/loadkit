package store

import (
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
)

func testStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func man(runID string) bundle.Manifest {
	return bundle.Manifest{
		RunID: runID, DeviceID: "dev1", PlatformID: "plat-linux", Workload: "blender",
		Pass: 1, BundleHash: "hash-" + runID, RigbenchVersion: "0.0.1-p0",
		Primed: true, CacheWarmed: true,
	}
}

func TestRecordAndReadBack(t *testing.T) {
	s := testStore(t)
	m := metrics.Metrics{FrameCount: 1000, FPSAvg: 60, FPS1PercentLow: 45}
	if err := s.RecordRun(man("r1"), m); err != nil {
		t.Fatal(err)
	}
	// man() gives every run the same settings/cache_warmed/primed, so this is
	// a single population - SelectRuns with an empty filter is unambiguous.
	rows, _, err := s.SelectRuns("dev1", "plat-linux", "blender", Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("got %d rows, want 1", len(rows))
	}
	if rows[0].Metrics.FPSAvg != 60 {
		t.Errorf("FPSAvg = %v, want 60", rows[0].Metrics.FPSAvg)
	}
	if rows[0].Manifest.BundleHash != "hash-r1" {
		t.Errorf("BundleHash = %q, want hash-r1", rows[0].Manifest.BundleHash)
	}
}

func TestRecordIsIdempotentOnRunID(t *testing.T) {
	s := testStore(t)
	m := metrics.Metrics{FPSAvg: 60}
	if err := s.RecordRun(man("r1"), m); err != nil {
		t.Fatal(err)
	}
	if err := s.RecordRun(man("r1"), metrics.Metrics{FPSAvg: 99}); err != nil {
		t.Fatal(err)
	}
	rows, _, _ := s.SelectRuns("dev1", "plat-linux", "blender", Filter{})
	if len(rows) != 1 {
		t.Fatalf("got %d rows, want 1 - re-recording a run id must replace, not duplicate", len(rows))
	}
	if rows[0].Metrics.FPSAvg != 99 {
		t.Errorf("FPSAvg = %v, want 99 - the later record should win", rows[0].Metrics.FPSAvg)
	}
}

func TestRunWithoutBundleHashIsRefused(t *testing.T) {
	s := testStore(t)
	bad := man("r2")
	bad.BundleHash = ""
	if err := s.RecordRun(bad, metrics.Metrics{FPSAvg: 60}); err == nil {
		t.Fatal("RecordRun() = nil for a run with no bundle hash; spec §B4 forbids storing one")
	}
}

func TestRunWithWhitespaceOnlyBundleHashIsRefused(t *testing.T) {
	s := testStore(t)
	bad := man("r3")
	bad.BundleHash = "   "
	if err := s.RecordRun(bad, metrics.Metrics{FPSAvg: 60}); err == nil {
		t.Fatal("RecordRun() = nil for a run with a whitespace-only bundle hash; spec §B4 forbids storing one")
	}
}

func TestOpenIsIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "index.sqlite")
	s1, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s1.Close()
	s2, err := Open(path)
	if err != nil {
		t.Fatalf("second Open() = %v, want nil - migrations must be re-runnable", err)
	}
	s2.Close()
}
