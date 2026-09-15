package navloop

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

// RunSession runs goals in order against a shared transcript and budget,
// bounded by a session wall-clock. The first non-"reached" outcome stops the
// session and is returned; if every goal reaches, the last outcome is returned.
func RunSession(d Deps, goals []SubGoal, now func() time.Time, wall time.Duration, tr *Transcript) Outcome {
	start := now()
	tr.StartedAt = start.UTC().Format(time.RFC3339)
	var last Outcome
	for _, g := range goals {
		if now().Sub(start) > wall {
			return Outcome{Status: "aborted", SubGoal: g.Name, Reason: "wall-clock budget exceeded"}
		}
		last = RunSubGoal(d, g, tr)
		if last.Status != "reached" {
			return last
		}
	}
	return last
}

// Save writes the transcript as indented JSON, creating parent directories.
func (t *Transcript) Save(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(t, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}
