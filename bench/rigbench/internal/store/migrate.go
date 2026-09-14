package store

import (
	"database/sql"
	"encoding/json"
	"fmt"

	"github.com/bunnystrike/rigbench/internal/bundle"
)

const schemaDDL = `
CREATE TABLE IF NOT EXISTS runs (
  run_id            TEXT PRIMARY KEY,
  device_id         TEXT NOT NULL,
  platform_id       TEXT NOT NULL,
  workload          TEXT NOT NULL,
  pass              INTEGER NOT NULL DEFAULT 0,
  bundle_hash       TEXT NOT NULL,
  rigbench_version  TEXT NOT NULL,
  primed            INTEGER NOT NULL DEFAULT 0,
  cache_warmed      INTEGER NOT NULL DEFAULT 0,
  power_source      TEXT NOT NULL DEFAULT '',
  storage_source    TEXT NOT NULL DEFAULT '',
  steam_build_id    TEXT NOT NULL DEFAULT '',
  started_at        TEXT NOT NULL DEFAULT '',
  manifest_json     TEXT NOT NULL,
  metrics_json      TEXT NOT NULL,
  settings_key      TEXT NOT NULL DEFAULT ''
);
`

const lookupIndexName = "idx_runs_lookup"

var lookupIndexColumns = []string{"device_id", "platform_id", "workload", "settings_key"}

const lookupIndexDDL = `CREATE INDEX IF NOT EXISTS idx_runs_lookup ON runs (device_id, platform_id, workload, settings_key);`

func migrate(db *sql.DB) error {
	if _, err := db.Exec(schemaDDL); err != nil {
		return err
	}
	// A database created before settings_key existed has a runs TABLE that
	// still lacks the column. CREATE TABLE IF NOT EXISTS above is a no-op for
	// it, so the column has to be added explicitly. This is the whole reason
	// the store can gain a selector without anyone re-capturing anything.
	//
	// The column add is deliberately done BEFORE the index is touched, not
	// folded into schemaDDL: on a legacy database CREATE TABLE IF NOT EXISTS
	// is a no-op (the table already exists), but any CREATE INDEX below is
	// not conditional on the table being new - it runs regardless and would
	// fail with "no such column: settings_key" if it ran before the ALTER
	// TABLE here.
	has, err := hasColumn(db, "runs", "settings_key")
	if err != nil {
		return err
	}
	if !has {
		if _, err := db.Exec(`ALTER TABLE runs ADD COLUMN settings_key TEXT NOT NULL DEFAULT ''`); err != nil {
			return fmt.Errorf("store: add settings_key column: %w", err)
		}
	}
	if err := ensureLookupIndex(db); err != nil {
		return err
	}
	return backfillSettingsKeys(db)
}

// ensureLookupIndex makes idx_runs_lookup cover lookupIndexColumns, even on a
// database whose index predates settings_key.
//
// `CREATE INDEX IF NOT EXISTS` alone is not enough for that: SQLite decides
// "already exists" by NAME, not by definition, so a same-named index with
// fewer columns is left exactly as it was - no error, no warning, the CREATE
// simply does nothing. A database that was ever opened before this column
// existed already has a three-column idx_runs_lookup (device_id, platform_id,
// workload) sitting in sqlite_master, and running plain `CREATE INDEX IF NOT
// EXISTS ... settings_key` against it would silently keep that stale
// definition forever. Queries would still return correct rows - the index is
// an optimization, not a constraint - but the whole point of adding
// settings_key to lookupIndexColumns was for idx_runs_lookup to cover the
// column PopulationsFor and SelectRuns (store.go) actually query and group
// on; a database stuck on the old three-column definition would silently
// keep an index that does not match what this package now needs it to
// index. This checks the live definition via pragma_index_info and rebuilds
// it when it doesn't match lookupIndexColumns.
func ensureLookupIndex(db *sql.DB) error {
	cols, err := indexColumns(db, lookupIndexName)
	if err != nil {
		return fmt.Errorf("store: inspect %s: %w", lookupIndexName, err)
	}
	if cols != nil && !stringsEqual(cols, lookupIndexColumns) {
		if _, err := db.Exec(`DROP INDEX ` + lookupIndexName); err != nil {
			return fmt.Errorf("store: drop stale %s before rebuilding it: %w", lookupIndexName, err)
		}
	}
	if _, err := db.Exec(lookupIndexDDL); err != nil {
		return fmt.Errorf("store: create lookup index: %w", err)
	}
	return nil
}

// indexColumns returns an index's columns in index order, or nil if no index
// by that name exists. pragma_index_info is silent (zero rows, no error) for
// an unknown index name, which is what makes the nil-means-absent contract
// safe to rely on here.
func indexColumns(db *sql.DB, name string) ([]string, error) {
	rows, err := db.Query(`SELECT name FROM pragma_index_info(?) ORDER BY seqno`, name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			return nil, err
		}
		cols = append(cols, c)
	}
	return cols, rows.Err()
}

func stringsEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func hasColumn(db *sql.DB, table, col string) (bool, error) {
	rows, err := db.Query(`SELECT name FROM pragma_table_info(?)`, table)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return false, err
		}
		if name == col {
			return true, nil
		}
	}
	return false, rows.Err()
}

// backfillSettingsKeys computes the key for every row that does not have one.
//
// The empty string is a safe "not yet backfilled" sentinel because SettingsKey
// never returns "" - even a run with no settings at all encodes to a non-empty
// JSON object (see SettingsKey's comment). That is what makes this function
// safe to run on every migrate(), including ones where nothing is stale: it
// is idempotent in the sense that matters, not in the sense of "does
// nothing" - a row can legitimately still hold the sentinel at migrate time
// (a row written by a pre-settings_key rigbench sits at the column's
// ALTER-TABLE default, "", until this backfill runs; RecordRun itself always
// sets settings_key on both insert and re-record, so it never produces a
// fresh sentinel row), and this function finds and backfills exactly those
// legacy rows every time, correctly, rather than skipping them because a
// previous migration already ran.
//
// A row whose manifest_json cannot be decoded FAILS the migration rather than
// being skipped. Skipping would leave it holding the sentinel, and every such
// row would then answer to the same empty key - silently merging unrelated
// passes into one population, which is the exact defect this column exists to
// prevent.
func backfillSettingsKeys(db *sql.DB) error {
	rows, err := db.Query(`SELECT run_id, manifest_json FROM runs WHERE settings_key = ''`)
	if err != nil {
		return fmt.Errorf("store: scan rows needing a settings key: %w", err)
	}
	type pending struct{ runID, key string }
	var todo []pending
	for rows.Next() {
		var runID, mj string
		if err := rows.Scan(&runID, &mj); err != nil {
			rows.Close()
			return err
		}
		var m bundle.Manifest
		if err := json.Unmarshal([]byte(mj), &m); err != nil {
			rows.Close()
			return fmt.Errorf("store: run %s has an undecodable manifest_json, so its comparability key cannot be computed; refusing to open an index that would pool it with unrelated passes: %w", runID, err)
		}
		k, err := SettingsKey(m)
		if err != nil {
			rows.Close()
			return err
		}
		todo = append(todo, pending{runID, k})
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	// The read cursor above must be fully drained and closed before this loop
	// runs: sqlite will not accept a write on a connection that still has an
	// open read cursor over the same table.
	for _, p := range todo {
		if _, err := db.Exec(`UPDATE runs SET settings_key=? WHERE run_id=?`, p.key, p.runID); err != nil {
			return fmt.Errorf("store: backfill settings key for run %s: %w", p.runID, err)
		}
	}
	return nil
}
