package gamerun

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func readStatus(t *testing.T, path string) Status {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var s Status
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatalf("status file is not valid JSON (%v): %s", err, raw)
	}
	return s
}

func TestStatusEventsAreCumulative(t *testing.T) {
	p := filepath.Join(t.TempDir(), "run.json")
	w := NewStatusWriter(p, "run-1")

	if err := w.Emit("launch", "cyberpunk2077"); err != nil {
		t.Fatal(err)
	}
	if err := w.Emit("pass_started", "pass 1"); err != nil {
		t.Fatal(err)
	}

	s := readStatus(t, p)
	if len(s.Events) != 2 {
		t.Fatalf("events = %d, want 2 (the array is cumulative, not a delta)", len(s.Events))
	}
	if s.Events[0].Kind != "launch" || s.Events[1].Kind != "pass_started" {
		t.Fatalf("events out of order: %+v", s.Events)
	}
	if s.Phase != "pass_started" {
		t.Fatalf("Phase = %q, want the latest event kind", s.Phase)
	}
	if s.Terminal {
		t.Fatal("Terminal = true before Finish")
	}
	if s.RunID != "run-1" {
		t.Fatalf("RunID = %q, want run-1", s.RunID)
	}
}

func TestStatusFinishMarksTerminal(t *testing.T) {
	p := filepath.Join(t.TempDir(), "run.json")
	w := NewStatusWriter(p, "run-1")
	_ = w.Emit("launch", "")
	if err := w.Finish(false, "game exited without benchmarking"); err != nil {
		t.Fatal(err)
	}

	s := readStatus(t, p)
	if !s.Terminal || s.OK {
		t.Fatalf("Terminal=%v OK=%v, want true/false", s.Terminal, s.OK)
	}
	if s.Error != "game exited without benchmarking" {
		t.Fatalf("Error = %q", s.Error)
	}
	if len(s.Events) != 1 {
		t.Fatalf("Finish lost the event history: %+v", s.Events)
	}
}

func TestStatusWriteLeavesNoTempFileBehind(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "run.json")
	w := NewStatusWriter(p, "run-1")
	_ = w.Emit("launch", "")
	_ = w.Finish(true, "")

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	// temp+rename is the contract; a leftover temp file means a reader could
	// find two files and pick the wrong one.
	if len(entries) != 1 || entries[0].Name() != "run.json" {
		var names []string
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("directory = %v, want exactly [run.json]", names)
	}
}

func TestNilStatusWriterIsSafe(t *testing.T) {
	// ExecOptions.Status is nil whenever --status-file is not passed, and every
	// call site calls Emit unconditionally. A nil receiver must be a no-op, not
	// a panic that kills a real benchmark run.
	var w *StatusWriter
	if err := w.Emit("launch", ""); err != nil {
		t.Fatalf("nil Emit returned %v, want nil", err)
	}
	if err := w.Finish(true, ""); err != nil {
		t.Fatalf("nil Finish returned %v, want nil", err)
	}
}

// LoadKit's first Steam Machine run named a status file in a directory that didn't exist yet;
// every write failed silently and a good run read back as "no status".
func TestStatusWriterCreatesItsDirectory(t *testing.T) {
	p := filepath.Join(t.TempDir(), "not", "yet", "there", "run.json")
	w := NewStatusWriter(p, "run-1")
	if err := w.Emit("started", ""); err != nil {
		t.Fatal(err)
	}
	if s := readStatus(t, p); len(s.Events) != 1 || s.Events[0].Kind != "started" {
		t.Fatalf("unexpected status: %+v", s)
	}
}
