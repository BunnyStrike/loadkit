// Package store indexes sealed runs for querying. The bundles remain the source
// of truth; this is a derived index and may be rebuilt from them at any time.
package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	_ "modernc.org/sqlite"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
)

// ErrNoBundleHash is returned when a run has no evidence behind it.
var ErrNoBundleHash = errors.New("store: run has no bundle_hash; refusing to index an unevidenced run")

// Store is the SQLite run index.
type Store struct{ db *sql.DB }

// Row is one indexed run.
type Row struct {
	Manifest bundle.Manifest
	Metrics  metrics.Metrics
}

// Open opens (creating if needed) the index at path and applies migrations.
func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("store: open %s: %w", path, err)
	}
	if err := migrate(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: migrate %s: %w", path, err)
	}
	return &Store{db: db}, nil
}

// Close releases the database.
func (s *Store) Close() error { return s.db.Close() }

// RecordRun indexes one sealed run. Re-recording the same run_id replaces it.
func (s *Store) RecordRun(m bundle.Manifest, mt metrics.Metrics) error {
	if strings.TrimSpace(m.BundleHash) == "" {
		return ErrNoBundleHash
	}
	mj, err := json.Marshal(m)
	if err != nil {
		return err
	}
	tj, err := json.Marshal(mt)
	if err != nil {
		return err
	}
	// settings_key is a run's comparability identity (see SettingsKey's
	// comment), derived from manifest_json/primed/cache_warmed - the same
	// fields the upsert below already refreshes on conflict. It is computed
	// here, at record time, rather than left to the next Open's backfill,
	// because leaving it at the "" sentinel until then means every run
	// indexed within one process's lifetime answers to the same empty key -
	// pooling unrelated passes recorded in the same session, which is the
	// exact defect settings_key exists to prevent.
	key, err := SettingsKey(m)
	if err != nil {
		return err
	}
	// INVARIANT: the upsert below refreshes bundle_hash, manifest_json,
	// metrics_json, primed, cache_warmed and settings_key - it deliberately
	// leaves the remaining identity columns (device_id, platform_id,
	// workload, pass, rigbench_version, power_source, storage_source,
	// steam_build_id, started_at) untouched on conflict, because
	// re-recording a run_id must never change WHICH device/platform/workload
	// it belongs to.
	//
	// settings_key is refreshed, unlike those, precisely because it is
	// DERIVED from columns this statement already refreshes: leaving it
	// stale while manifest_json moved on would let the indexed key disagree
	// with the JSON blob it was computed from, and SelectRuns/PopulationsFor
	// would then group the row under the OLD population while returning the
	// NEW manifest. If a caller ever needs this statement to also change a
	// run's device/platform/workload on re-record, THAT still requires
	// widening it first - those columns are what SelectRuns's WHERE keys on.
	_, err = s.db.Exec(`
		INSERT INTO runs (run_id, device_id, platform_id, workload, pass, bundle_hash,
		                  rigbench_version, primed, cache_warmed, power_source,
		                  storage_source, steam_build_id, started_at, manifest_json, metrics_json,
		                  settings_key)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(run_id) DO UPDATE SET
		  bundle_hash=excluded.bundle_hash, manifest_json=excluded.manifest_json,
		  metrics_json=excluded.metrics_json, primed=excluded.primed,
		  cache_warmed=excluded.cache_warmed, settings_key=excluded.settings_key`,
		m.RunID, m.DeviceID, m.PlatformID, m.Workload, m.Pass, m.BundleHash,
		m.RigbenchVersion, boolToInt(m.Primed), boolToInt(m.CacheWarmed), m.PowerSource,
		m.StorageSource, m.SteamBuildID, m.StartedAt, string(mj), string(tj), key)
	if err != nil {
		return fmt.Errorf("store: record run %s: %w", m.RunID, err)
	}
	return nil
}

// AmbiguousPopulationError is returned when more than one comparable group
// of passes satisfies the caller's filter. It carries every candidate so the
// caller can print them: the operator's next action is to narrow the filter,
// and they can only do that if they are told what differs.
type AmbiguousPopulationError struct {
	Workload    string
	Populations []Population
}

func (e *AmbiguousPopulationError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "workload %s has %d comparable populations; name one in the plan:",
		e.Workload, len(e.Populations))
	for _, p := range e.Populations {
		b.WriteString("\n  " + describePopulation(p))
	}
	return b.String()
}

// NoPopulationError is returned when the filter matches nothing. It lists
// what DOES exist, because "no runs" with no further detail is
// indistinguishable from an empty index - and the two need very different
// responses from the operator.
type NoPopulationError struct {
	Workload  string
	Filter    Filter
	Available []Population
}

func (e *NoPopulationError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "workload %s has no passes matching %s", e.Workload, describeFilter(e.Filter))
	if len(e.Available) == 0 {
		b.WriteString("; no passes are indexed for it at all")
		return b.String()
	}
	b.WriteString("; indexed populations are:")
	for _, p := range e.Available {
		b.WriteString("\n  " + describePopulation(p))
	}
	return b.String()
}

// describePopulation renders one population for an operator. Settings keys
// are sorted so two runs of the same command print identically.
func describePopulation(p Population) string {
	keys := make([]string, 0, len(p.Settings))
	for k := range p.Settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys)+3)
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%s", k, p.Settings[k]))
	}
	parts = append(parts,
		fmt.Sprintf("cache_warmed=%t", p.CacheWarmed),
		fmt.Sprintf("primed=%t", p.Primed),
		fmt.Sprintf("%d passes", p.Count))
	return strings.Join(parts, "  ")
}

func describeFilter(f Filter) string {
	keys := make([]string, 0, len(f.Settings))
	for k := range f.Settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%s", k, f.Settings[k]))
	}
	if f.CacheWarmed != nil {
		parts = append(parts, fmt.Sprintf("cache_warmed=%t", *f.CacheWarmed))
	}
	if f.Primed != nil {
		parts = append(parts, fmt.Sprintf("primed=%t", *f.Primed))
	}
	if len(parts) == 0 {
		return "any settings"
	}
	// Joined with the same two-space separator describePopulation uses above:
	// NoPopulationError's message embeds both a describeFilter string and
	// describePopulation lines side by side, and a reader should not have to
	// notice a formatting difference means nothing.
	return strings.Join(parts, "  ")
}

// PopulationsFor lists the comparable groups of passes for a
// device/platform/workload, largest first. Ordering is by count descending
// then key, so repeated runs of the same command print the same list.
func (s *Store) PopulationsFor(deviceID, platformID, workload string) ([]Population, error) {
	rows, err := s.db.Query(
		`SELECT settings_key, count(*) FROM runs
		 WHERE device_id=? AND platform_id=? AND workload=?
		 GROUP BY settings_key ORDER BY count(*) DESC, settings_key`,
		deviceID, platformID, workload)
	if err != nil {
		return nil, fmt.Errorf("store: query populations for %s/%s/%s: %w", deviceID, platformID, workload, err)
	}
	defer rows.Close()

	var out []Population
	for rows.Next() {
		var key string
		var n int
		if err := rows.Scan(&key, &n); err != nil {
			return nil, err
		}
		p, err := DecodeSettingsKey(key)
		if err != nil {
			return nil, err
		}
		p.Count = n
		out = append(out, p)
	}
	return out, rows.Err()
}

// SelectRuns returns the passes of the SINGLE population matching f.
//
// This replaces the old RunsFor, which selected on device+platform+workload
// only and therefore pooled every pass ever recorded for that triple
// regardless of comparability - on the corpus that motivated this change, 21
// passes across two resolutions and two cache states, at 90.87% spread, with
// three verified 0.21%-spread passes drowned inside it.
//
// RunsFor is deliberately NOT kept as a convenience wrapper: an unfiltered
// query left available is how a future call site silently reintroduces the
// pooling this exists to stop.
func (s *Store) SelectRuns(deviceID, platformID, workload string, f Filter) ([]Row, Population, error) {
	pops, err := s.PopulationsFor(deviceID, platformID, workload)
	if err != nil {
		return nil, Population{}, err
	}
	var match []Population
	for _, p := range pops {
		if f.Matches(p) {
			match = append(match, p)
		}
	}
	switch len(match) {
	case 0:
		return nil, Population{}, &NoPopulationError{Workload: workload, Filter: f, Available: pops}
	case 1:
		rows, err := s.runsForKey(deviceID, platformID, workload, match[0].SettingsKey)
		return rows, match[0], err
	default:
		return nil, Population{}, &AmbiguousPopulationError{Workload: workload, Populations: match}
	}
}

func (s *Store) runsForKey(deviceID, platformID, workload, key string) ([]Row, error) {
	rows, err := s.db.Query(
		`SELECT run_id, manifest_json, metrics_json FROM runs
		 WHERE device_id=? AND platform_id=? AND workload=? AND settings_key=? ORDER BY pass`,
		deviceID, platformID, workload, key)
	if err != nil {
		return nil, fmt.Errorf("store: query runs for %s/%s/%s: %w", deviceID, platformID, workload, err)
	}
	defer rows.Close()

	var out []Row
	for rows.Next() {
		var runID, mj, tj string
		if err := rows.Scan(&runID, &mj, &tj); err != nil {
			return nil, fmt.Errorf("store: scan run: %w", err)
		}
		var r Row
		if err := json.Unmarshal([]byte(mj), &r.Manifest); err != nil {
			return nil, fmt.Errorf("store: unmarshal manifest for run %s: %w", runID, err)
		}
		if err := json.Unmarshal([]byte(tj), &r.Metrics); err != nil {
			return nil, fmt.Errorf("store: unmarshal metrics for run %s: %w", runID, err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// All returns every indexed run. It exists for callers that need the whole
// corpus rather than one device's slice - `rigbench index` verification and,
// later, the operator console's run list.
func (s *Store) All() ([]Row, error) {
	rows, err := s.db.Query(`SELECT manifest_json, metrics_json FROM runs ORDER BY run_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Row
	for rows.Next() {
		var mj, tj []byte
		if err := rows.Scan(&mj, &tj); err != nil {
			return nil, err
		}
		var r Row
		if err := json.Unmarshal(mj, &r.Manifest); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(tj, &r.Metrics); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// DevicePlatform is one device/platform pair present in the index, with how
// many runs sit under it.
type DevicePlatform struct {
	DeviceID   string
	PlatformID string
	Count      int
}

// DevicePlatforms lists every distinct device/platform pair the index holds.
//
// It exists for one diagnostic: a platform id is derived from the OS, kernel,
// driver, Steam packaging and session type, so an OS update can change it and
// leave a perfectly good corpus indexed under the previous id. Without this,
// the resulting failure reads as "no runs" and is indistinguishable from an
// empty index - which is exactly what happened on 2026-08-08 when a SteamOS
// update moved a 21-run corpus out from under the detected id.
//
// Ordered by count descending, then device and platform, so the message a
// caller builds from it is stable across runs rather than reflecting whatever
// order sqlite happened to return.
func (s *Store) DevicePlatforms() ([]DevicePlatform, error) {
	rows, err := s.db.Query(
		`SELECT device_id, platform_id, count(*) FROM runs
		 GROUP BY device_id, platform_id
		 ORDER BY count(*) DESC, device_id, platform_id`)
	if err != nil {
		return nil, fmt.Errorf("store: query device/platform pairs: %w", err)
	}
	defer rows.Close()

	var out []DevicePlatform
	for rows.Next() {
		var dp DevicePlatform
		if err := rows.Scan(&dp.DeviceID, &dp.PlatformID, &dp.Count); err != nil {
			return nil, err
		}
		out = append(out, dp)
	}
	return out, rows.Err()
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
