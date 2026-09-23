// This file implements the --status-file contract shared with Loadkit
// (novalite lane/loadkit-bench, "Loadkit x rigbench local benchmark (Layer 1)").
// It is the ONLY progress writer in gamerun by design: an earlier operator-
// console draft proposed a second, append-only NDJSON --events log, and it was
// withdrawn because two writers can disagree about what a run did.
//
// Two properties are load-bearing and must not be "simplified" away:
//
//  1. TEMP + RENAME. Loadkit polls this file to reattach to a run that outlived
//     the Electron app that spawned it. A reader landing mid-write on a
//     truncate-in-place file can parse a half-written document as terminal and
//     report a finished run that is still going.
//
//  2. CUMULATIVE Events. The array always holds every transition so far, never
//     a delta. Loadkit deliberately does NOT poll during a capture (a GUI on the
//     device under test perturbs the very frame budget being measured), so it
//     reads this file once, afterwards, and must still see the whole history.
//     It also means the controller-side operator console loses nothing if a
//     poll is missed.
//
// Note for readers of this file: because rename REPLACES THE INODE, `tail -f`
// follows the old, deleted file and silently sees nothing forever. Poll and
// re-read the whole file; never tail it.
package gamerun

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Event is one state transition in a run.
type Event struct {
	At     string `json:"at"` // RFC3339
	Kind   string `json:"kind"`
	Detail string `json:"detail,omitempty"`
}

// Status is the whole snapshot: current phase plus every transition so far.
type Status struct {
	RunID    string  `json:"run_id"`
	Phase    string  `json:"phase"`
	Terminal bool    `json:"terminal"`
	OK       bool    `json:"ok"`
	Error    string  `json:"error,omitempty"`
	Events   []Event `json:"events"`
}

// StatusWriter serializes writes to the status file. A nil *StatusWriter is a
// valid no-op receiver: ExecOptions.Status is nil whenever --status-file was
// not passed, and callers emit unconditionally rather than guarding every call.
type StatusWriter struct {
	mu     sync.Mutex
	path   string
	status Status
}

// NewStatusWriter returns a writer for path. It writes nothing itself; the
// caller decides when the first snapshot lands. cmd/rigbench constructs this
// immediately after flag parsing and emits eagerly, so that a pre-flight
// refusal (a missing recipe, a session-mode gate abort) still leaves a
// terminal file - "no file at all" is indistinguishable to a reattaching
// client from "still running", which is the exact ambiguity this contract
// exists to remove. A file that exists but is non-terminal is the wanted
// outcome for a process that was killed: it is precisely what the client's
// "process gone + non-terminal => abandoned" rule keys off.
func NewStatusWriter(path, runID string) *StatusWriter {
	return &StatusWriter{path: path, status: Status{RunID: runID, Events: []Event{}}}
}

// Emit appends a transition and rewrites the snapshot.
func (w *StatusWriter) Emit(kind, detail string) error {
	if w == nil {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.status.Events = append(w.status.Events, Event{
		At: time.Now().UTC().Format(time.RFC3339), Kind: kind, Detail: detail,
	})
	w.status.Phase = kind
	return w.write()
}

// Finish records the terminal state. After this the file's Terminal field is
// true, which is the signal a reattaching client waits for.
func (w *StatusWriter) Finish(ok bool, errMsg string) error {
	if w == nil {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.status.Terminal = true
	w.status.OK = ok
	w.status.Error = errMsg
	if ok {
		w.status.Phase = "done"
	} else {
		w.status.Phase = "failed"
	}
	return w.write()
}

// write serializes the snapshot to a temp file in the SAME directory and
// renames it over the target. Same directory matters: rename is only atomic
// within a filesystem, and /tmp is frequently a different one.
func (w *StatusWriter) write() error {
	raw, err := json.Marshal(w.status)
	if err != nil {
		return fmt.Errorf("marshaling status: %w", err)
	}
	dir := filepath.Dir(w.path)
	// Create the directory: a caller that names a status file in a directory that doesn't exist yet
	// otherwise gets every write failing, and a detached run has no one watching for that. LoadKit's
	// first Steam Machine run (2026-09-23) captured three good passes and still read back as "no
	// status" because of exactly this.
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("creating status directory %s: %w", dir, err)
	}
	tmp, err := os.CreateTemp(dir, ".status-*")
	if err != nil {
		return fmt.Errorf("creating temp status file in %s: %w", dir, err)
	}
	name := tmp.Name()
	if _, err := tmp.Write(raw); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err := os.Rename(name, w.path); err != nil {
		os.Remove(name)
		return fmt.Errorf("renaming status file into place: %w", err)
	}
	return nil
}
