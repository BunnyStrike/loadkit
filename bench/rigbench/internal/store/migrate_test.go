package store

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
)

// openLegacy creates a store at path using the PRE-settings_key schema, so
// the migration has something real to upgrade.
func openLegacy(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE runs (
	  run_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, platform_id TEXT NOT NULL,
	  workload TEXT NOT NULL, pass INTEGER NOT NULL DEFAULT 0, bundle_hash TEXT NOT NULL,
	  rigbench_version TEXT NOT NULL, primed INTEGER NOT NULL DEFAULT 0,
	  cache_warmed INTEGER NOT NULL DEFAULT 0, power_source TEXT NOT NULL DEFAULT '',
	  storage_source TEXT NOT NULL DEFAULT '', steam_build_id TEXT NOT NULL DEFAULT '',
	  started_at TEXT NOT NULL DEFAULT '', manifest_json TEXT NOT NULL, metrics_json TEXT NOT NULL)`)
	if err != nil {
		t.Fatal(err)
	}
	return db
}

func TestMigrateBackfillsSettingsKeyFromStoredManifests(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	db := openLegacy(t, path)
	_, err := db.Exec(
		`INSERT INTO runs (run_id, device_id, platform_id, workload, bundle_hash,
		 rigbench_version, primed, cache_warmed, manifest_json, metrics_json)
		 VALUES ('r1','dev','plat','alien-isolation','aa','0.1.0',1,1,
		 '{"settings":{"resolution":"3840x2160"},"cache_warmed":true,"primed":true}','{}')`)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()

	st, err := Open(path) // Open runs migrate
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	var key string
	if err := st.db.QueryRow(`SELECT settings_key FROM runs WHERE run_id='r1'`).Scan(&key); err != nil {
		t.Fatal(err)
	}
	want := `{"cache_warmed":true,"primed":true,"settings":{"resolution":"3840x2160"}}`
	if key != want {
		t.Errorf("backfilled key = %s, want %s", key, want)
	}
}

// A row whose manifest cannot be decoded must FAIL the migration. Leaving it
// with the empty-string sentinel would silently merge it into a population it
// has nothing to do with.
func TestMigrateFailsOnUndecodableManifest(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bad.sqlite")
	db := openLegacy(t, path)
	_, err := db.Exec(
		`INSERT INTO runs (run_id, device_id, platform_id, workload, bundle_hash,
		 rigbench_version, manifest_json, metrics_json)
		 VALUES ('r1','dev','plat','w','aa','0.1.0','{not json','{}')`)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()

	if _, err := Open(path); err == nil {
		t.Fatal("Open must fail when a stored manifest cannot be decoded")
	}
}

// A database that was ever opened before settings_key existed already has a
// three-column idx_runs_lookup sitting in sqlite_master. CREATE INDEX IF NOT
// EXISTS matches by name only, so run against that database it would find
// "idx_runs_lookup already exists" and leave the stale three-column
// definition in place forever - no error, no warning, just an index that
// silently never covers the new selector. This proves migrate() detects that
// and rebuilds it, rather than merely proving the happy path where the index
// does not exist yet.
func TestMigrateUpgradesStaleLookupIndex(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stale-index.sqlite")
	db := openLegacy(t, path)
	if _, err := db.Exec(`CREATE INDEX idx_runs_lookup ON runs (device_id, platform_id, workload)`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	st, err := Open(path) // Open runs migrate
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	got, err := indexColumns(st.db, "idx_runs_lookup")
	if err != nil {
		t.Fatal(err)
	}
	if !stringsEqual(got, lookupIndexColumns) {
		t.Errorf("idx_runs_lookup columns = %v, want %v (stale pre-settings_key definition was not upgraded)", got, lookupIndexColumns)
	}
}

func TestMigrateIsIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "twice.sqlite")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	var m bundle.Manifest
	m.RunID, m.DeviceID, m.PlatformID, m.Workload = "r1", "dev", "plat", "w"
	m.BundleHash, m.RigbenchVersion = "aa", "0.1.0"
	m.Settings = map[string]string{"resolution": "4k"}
	if err := st.RecordRun(m, metrics.Metrics{}); err != nil {
		t.Fatal(err)
	}
	st.Close()

	st2, err := Open(path) // second migrate over an already-migrated db
	if err != nil {
		t.Fatalf("second Open: %v", err)
	}
	defer st2.Close()
	var n int
	if err := st2.db.QueryRow(`SELECT count(*) FROM runs WHERE settings_key=''`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Errorf("%d rows left with the empty sentinel after re-migrating", n)
	}
}
