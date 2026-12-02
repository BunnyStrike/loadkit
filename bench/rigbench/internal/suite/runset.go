package suite

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// RunSetSchema tags the manifest format.
const RunSetSchema = "rigbench.runset/1"

// RunSet is the run-set manifest: the full matrix with per-cell completion.
// It is rewritten after every cell so a hard-frozen box (the findings log: SteamOS
// on the Steam Machine hard-freezes mid-run) still leaves a truthful partial
// manifest behind.
type RunSet struct {
	Schema      string       `json:"schema"`
	RunSetID    string       `json:"runset_id"`
	Suite       SuiteMeta    `json:"suite"`
	DeviceID    string       `json:"device_id"`
	PlatformID  string       `json:"platform_id"`
	StartedAt   string       `json:"started_at"`
	FinishedAt  *string      `json:"finished_at"`
	Environment RunSetEnv    `json:"environment"`
	Cells       []CellResult `json:"cells"`
}

// SuiteMeta names the suite the run-set executed.
type SuiteMeta struct {
	ID      string `json:"id"`
	Version int    `json:"version"`
	Passes  int    `json:"passes"`
}

// RunSetEnv holds session-level stated conditions.
type RunSetEnv struct {
	AmbientC *float64 `json:"ambient_c"`
}

// CellResult is one matrix cell's outcome.
type CellResult struct {
	Title          string   `json:"title"`
	Preset         string   `json:"preset"`
	Variant        string   `json:"variant"`
	Status         string   `json:"status"` // pending | running | ok | failed | skipped | blocked
	PassesExpected int      `json:"passes_expected"`
	PassesOK       int      `json:"passes_ok"`
	RunIDs         []string `json:"run_ids"`
	FailureReason  *string  `json:"failure_reason"`
	FailureDetail  *string  `json:"failure_detail"`
	StartedAt      *string  `json:"started_at"`
	FinishedAt     *string  `json:"finished_at"`
}

// NewRunSet lays out every cell as pending.
func NewRunSet(s Suite, deviceID, platformID string, started time.Time, ambient *float64) *RunSet {
	rs := &RunSet{
		Schema:      RunSetSchema,
		RunSetID:    RunSetID(s, started),
		Suite:       SuiteMeta{ID: s.ID, Version: s.Version, Passes: s.Passes},
		DeviceID:    deviceID,
		PlatformID:  platformID,
		StartedAt:   started.UTC().Format(time.RFC3339),
		Environment: RunSetEnv{AmbientC: ambient},
	}
	for _, c := range s.Cells() {
		rs.Cells = append(rs.Cells, CellResult{
			Title: c.Title.ID, Preset: c.Preset, Variant: c.Variant,
			Status: "pending", PassesExpected: c.Passes, RunIDs: []string{},
		})
	}
	return rs
}

// RunSetID is <suite>-v<version>-<UTC stamp>.
func RunSetID(s Suite, started time.Time) string {
	return fmt.Sprintf("%s-v%d-%s", s.ID, s.Version, started.UTC().Format("20060102T150405Z"))
}

// Cell returns the result slot for a cell.
func (rs *RunSet) Cell(c Cell) *CellResult {
	for i := range rs.Cells {
		r := &rs.Cells[i]
		if r.Title == c.Title.ID && r.Preset == c.Preset && r.Variant == c.Variant {
			return r
		}
	}
	return nil
}

// Finish stamps the end of the run-set.
func (rs *RunSet) Finish(at time.Time) {
	s := at.UTC().Format(time.RFC3339)
	rs.FinishedAt = &s
}

// Path is where the manifest lives: beside its records, under the run-set's
// start date and device.
func (rs *RunSet) Path(recordsRoot string) string {
	day := "undated"
	if t, err := time.Parse(time.RFC3339, rs.StartedAt); err == nil {
		day = t.UTC().Format("2006-01-02")
	}
	return filepath.Join(recordsRoot, day, rs.DeviceID, rs.RunSetID+".runset.json")
}

// Write rewrites the manifest atomically (temp + rename).
func (rs *RunSet) Write(recordsRoot string) (string, error) {
	path := rs.Path(recordsRoot)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	b, err := json.MarshalIndent(rs, "", "  ")
	if err != nil {
		return "", err
	}
	b = append(b, '\n')
	tmp, err := os.CreateTemp(filepath.Dir(path), ".runset-*")
	if err != nil {
		return "", err
	}
	name := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(name)
		return "", err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return "", err
	}
	if err := os.Rename(name, path); err != nil {
		os.Remove(name)
		return "", err
	}
	return path, nil
}

// ReadRunSet loads a manifest.
func ReadRunSet(path string) (*RunSet, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var rs RunSet
	if err := json.Unmarshal(b, &rs); err != nil {
		return nil, fmt.Errorf("runset %s: %w", path, err)
	}
	return &rs, nil
}
