package store

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
)

// seedCorpus reproduces the population mix measured on the Steam Machine on
// 2026-08-08 - the corpus that motivated this whole change.
func seedCorpus(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	add := func(n int, prefix, res string, warmed bool) {
		for i := 0; i < n; i++ {
			var m bundle.Manifest
			m.RunID = prefix + string(rune('a'+i))
			m.DeviceID, m.PlatformID, m.Workload = "dev", "plat", "alien-isolation"
			m.BundleHash = m.RunID + "-hash"
			m.RigbenchVersion = "0.1.0"
			m.Settings = map[string]string{"resolution": res}
			m.CacheWarmed, m.Primed = warmed, true
			if err := st.RecordRun(m, metrics.Metrics{FPSAvg: 60}); err != nil {
				t.Fatal(err)
			}
		}
	}
	add(6, "hd", "2560x1440", false)
	add(6, "4kc", "3840x2160", false)
	add(9, "4kw", "3840x2160", true)
	return st
}

func TestPopulationsForSplitsTheMeasuredCorpus(t *testing.T) {
	st := seedCorpus(t)
	defer st.Close()

	pops, err := st.PopulationsFor("dev", "plat", "alien-isolation")
	if err != nil {
		t.Fatalf("PopulationsFor: %v", err)
	}
	if len(pops) != 3 {
		t.Fatalf("got %d populations, want 3: %+v", len(pops), pops)
	}
	// Ordered by count descending, so the largest is first and messages are stable.
	if pops[0].Count != 9 || pops[0].Settings["resolution"] != "3840x2160" || !pops[0].CacheWarmed {
		t.Errorf("first population = %+v, want the 9 warm 4K passes", pops[0])
	}
}

func TestSelectRunsReturnsTheOneMatchingPopulation(t *testing.T) {
	st := seedCorpus(t)
	defer st.Close()

	warm := true
	rows, pop, err := st.SelectRuns("dev", "plat", "alien-isolation", Filter{
		Settings: map[string]string{"resolution": "3840x2160"}, CacheWarmed: &warm})
	if err != nil {
		t.Fatalf("SelectRuns: %v", err)
	}
	if len(rows) != 9 {
		t.Errorf("got %d rows, want the 9 warm 4K passes", len(rows))
	}
	if pop.Count != 9 || !pop.CacheWarmed {
		t.Errorf("population = %+v", pop)
	}
	for _, r := range rows {
		if r.Manifest.Settings["resolution"] != "3840x2160" || !r.Manifest.CacheWarmed {
			t.Fatalf("row from the wrong population leaked in: %+v", r.Manifest)
		}
	}
}

// The headline behaviour: an unconstrained request over a mixed corpus
// REFUSES and names every candidate, instead of pooling 21 incomparable
// passes into one 90%-spread aggregate.
func TestSelectRunsRefusesWhenAmbiguous(t *testing.T) {
	st := seedCorpus(t)
	defer st.Close()

	_, _, err := st.SelectRuns("dev", "plat", "alien-isolation", Filter{})
	if err == nil {
		t.Fatal("an unfiltered request over 3 populations must refuse")
	}
	var amb *AmbiguousPopulationError
	if !errors.As(err, &amb) {
		t.Fatalf("want AmbiguousPopulationError, got %T: %v", err, err)
	}
	if len(amb.Populations) != 3 {
		t.Errorf("error carries %d populations, want 3", len(amb.Populations))
	}
	msg := err.Error()
	for _, want := range []string{"3840x2160", "2560x1440", "cache_warmed", "9", "6"} {
		if !strings.Contains(msg, want) {
			t.Errorf("message does not mention %q; an operator cannot act on it:\n%s", want, msg)
		}
	}
}

// A partial filter that still matches two populations must also refuse - the
// answer depends on a setting the caller did not pin.
func TestSelectRunsRefusesOnPartiallyNarrowedAmbiguity(t *testing.T) {
	st := seedCorpus(t)
	defer st.Close()

	_, _, err := st.SelectRuns("dev", "plat", "alien-isolation",
		Filter{Settings: map[string]string{"resolution": "3840x2160"}})
	var amb *AmbiguousPopulationError
	if !errors.As(err, &amb) {
		t.Fatalf("4K alone still matches warm and cold; want a refusal, got %v", err)
	}
	if len(amb.Populations) != 2 {
		t.Errorf("want 2 candidates, got %d", len(amb.Populations))
	}
}

func TestSelectRunsRefusesWhenNothingMatches(t *testing.T) {
	st := seedCorpus(t)
	defer st.Close()

	_, _, err := st.SelectRuns("dev", "plat", "alien-isolation",
		Filter{Settings: map[string]string{"resolution": "1280x720"}})
	var none *NoPopulationError
	if !errors.As(err, &none) {
		t.Fatalf("want NoPopulationError, got %T: %v", err, err)
	}
	if !strings.Contains(err.Error(), "3840x2160") {
		t.Errorf("a zero-match refusal must say what DOES exist:\n%s", err.Error())
	}
}

// Re-recording a run whose settings changed must move it to the new key. This
// is the drift the upsert's own invariant comment warns about: indexed
// columns disagreeing with the JSON blob.
func TestRecordRunRefreshesSettingsKeyOnConflict(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	var m bundle.Manifest
	m.RunID, m.DeviceID, m.PlatformID, m.Workload = "r1", "dev", "plat", "w"
	m.BundleHash, m.RigbenchVersion = "aa", "0.1.0"
	m.Settings = map[string]string{"resolution": "2560x1440"}
	m.Primed = true
	if err := st.RecordRun(m, metrics.Metrics{}); err != nil {
		t.Fatal(err)
	}

	m.Settings = map[string]string{"resolution": "3840x2160"}
	if err := st.RecordRun(m, metrics.Metrics{}); err != nil {
		t.Fatal(err)
	}

	pops, err := st.PopulationsFor("dev", "plat", "w")
	if err != nil {
		t.Fatal(err)
	}
	if len(pops) != 1 {
		t.Fatalf("re-recording must move the row, not duplicate it: %+v", pops)
	}
	if pops[0].Settings["resolution"] != "3840x2160" {
		t.Errorf("settings_key still reflects the OLD manifest: %+v", pops[0])
	}
}

// TestRecordRunPopulatesSettingsKeyWithoutReopening closes the gap Task 2
// left open: RecordRun did not compute settings_key, so rows written during
// one process's lifetime all sat at the "" sentinel until the NEXT Open ran
// the backfill. Two runs recorded back-to-back in the same session, with
// different settings, must land in different populations WITHOUT an
// intervening Close/Open - otherwise every run indexed in one session pools
// under the same empty key, which is the exact bug this task exists to fix.
func TestRecordRunPopulatesSettingsKeyWithoutReopening(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	mk := func(runID, res string) bundle.Manifest {
		var m bundle.Manifest
		m.RunID, m.DeviceID, m.PlatformID, m.Workload = runID, "dev", "plat", "w"
		m.BundleHash, m.RigbenchVersion = runID+"-hash", "0.1.0"
		m.Settings = map[string]string{"resolution": res}
		m.Primed = true
		return m
	}
	if err := st.RecordRun(mk("r1", "2560x1440"), metrics.Metrics{}); err != nil {
		t.Fatal(err)
	}
	if err := st.RecordRun(mk("r2", "3840x2160"), metrics.Metrics{}); err != nil {
		t.Fatal(err)
	}

	// No Close/Open between the two RecordRun calls above: if settings_key
	// were still only computed by the backfill on Open, both rows would sit
	// at the "" sentinel right now and this would report ONE population.
	pops, err := st.PopulationsFor("dev", "plat", "w")
	if err != nil {
		t.Fatal(err)
	}
	if len(pops) != 2 {
		t.Fatalf("got %d populations without reopening the store, want 2 (one per resolution): %+v", len(pops), pops)
	}
}

func TestDevicePlatformsListsPairsWithCounts(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	add := func(dev, plat, runID string) {
		var m bundle.Manifest
		m.RunID, m.DeviceID, m.PlatformID, m.Workload = runID, dev, plat, "w"
		m.BundleHash, m.RigbenchVersion = runID+"-hash", "0.1.0"
		if err := st.RecordRun(m, metrics.Metrics{}); err != nil {
			t.Fatal(err)
		}
	}
	add("devA", "platOld", "r1")
	add("devA", "platOld", "r2")
	add("devA", "platOld", "r3")
	add("devA", "platNew", "r4")

	got, err := st.DevicePlatforms()
	if err != nil {
		t.Fatalf("DevicePlatforms: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d pairs, want 2: %+v", len(got), got)
	}
	// Ordered by count descending, so the message is stable and the biggest
	// corpus - the one the operator most likely meant - is listed first.
	if got[0].PlatformID != "platOld" || got[0].Count != 3 {
		t.Errorf("first pair = %+v, want platOld with 3", got[0])
	}
	if got[1].PlatformID != "platNew" || got[1].Count != 1 {
		t.Errorf("second pair = %+v, want platNew with 1", got[1])
	}
}

func TestDevicePlatformsEmptyStore(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "i.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	got, err := st.DevicePlatforms()
	if err != nil {
		t.Fatalf("DevicePlatforms on an empty store must not error: %v", err)
	}
	if len(got) != 0 {
		t.Errorf("got %+v, want none", got)
	}
}
