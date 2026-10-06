// Package limiters lifts a game's frame limiters for one benchmark run and always puts them back.
//
// Every override is journaled BEFORE it is written: the journal holds each file's original bytes
// (or that it did not exist) and the hash of what rigbench is about to write. Restore puts a file
// back only while it still holds rigbench's bytes, so a change the player made meanwhile is never
// overwritten. See docs/superpowers/specs/2026-09-23-benchmark-frame-limiters-design.md.
package limiters

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Override is one file rigbench writes for the run.
type Override struct {
	Label   string // e.g. "dxvk: syncInterval"
	Path    string
	Content []byte
}

// Entry is one journaled file: its original bytes (Original nil = it did not exist) and the
// sha256 of the bytes rigbench wrote.
type Entry struct {
	Path       string  `json:"path"`
	Original   *string `json:"original,omitempty"` // base64
	WrittenSHA string  `json:"written_sha256"`
}

// Journal is the whole record for one run.
type Journal struct {
	RunID   string  `json:"run_id"`
	Entries []Entry `json:"entries"`
}

// Outcome reports what Restore did for one file. Status is "restored", "skipped" (the file no
// longer holds rigbench's bytes, left as is) or "failed".
type Outcome struct {
	Path   string
	Status string
	Err    string
}

// JournalPath is where the journal for a store lives: next to it.
func JournalPath(storePath string) string {
	return filepath.Join(filepath.Dir(storePath), "limiters-journal.json")
}

var dxvkKeys = []string{"dxgi.syncInterval", "d3d11.syncInterval"}

// DXVKOverride builds the dxvk.conf for installDir with both present intervals set to 0, keeping
// every other line of an existing dxvk.conf so a player's own DXVK settings stay in force.
func DXVKOverride(installDir string) (Override, error) {
	path := filepath.Join(installDir, "dxvk.conf")
	var lines []string
	if raw, err := os.ReadFile(path); err == nil {
		for _, l := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
			key := l
			if eq := strings.IndexByte(l, '='); eq >= 0 {
				key = l[:eq]
			}
			if isDXVKKey(strings.TrimSpace(key)) {
				continue
			}
			if strings.TrimSpace(l) != "" {
				lines = append(lines, l)
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return Override{}, fmt.Errorf("reading %s: %w", path, err)
	}
	for _, k := range dxvkKeys {
		lines = append(lines, k+" = 0")
	}
	return Override{Label: "dxvk: syncInterval", Path: path, Content: []byte(strings.Join(lines, "\n") + "\n")}, nil
}

func isDXVKKey(k string) bool {
	for _, want := range dxvkKeys {
		if k == want {
			return true
		}
	}
	return false
}

func sum(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func entryFor(path string, original []byte, existed bool, written []byte) Entry {
	e := Entry{Path: path, WrittenSHA: sum(written)}
	if existed {
		enc := base64.StdEncoding.EncodeToString(original)
		e.Original = &enc
	}
	return e
}

func writeJournal(path string, j Journal) error {
	raw, err := json.Marshal(j)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".limiters-journal-*")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(raw); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	// The journal must be on disk before any override is: a power loss after the override but
	// before the journal's bytes reach the disk would leave an override nothing can put back.
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return syncDir(filepath.Dir(path))
}

// syncDir makes a rename in dir durable.
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// recoverHint tells the player what to do with a journal rigbench can't read.
func recoverHint(journalPath string) string {
	return fmt.Sprintf("check the game folder by hand (a dxvk.conf rigbench wrote may still be there), then run "+
		"`rigbench limiters restore --discard --store %s` to delete the journal without restoring",
		filepath.Join(filepath.Dir(journalPath), "index.sqlite"))
}

func readJournal(journalPath string) (Journal, error) {
	var j Journal
	raw, err := os.ReadFile(journalPath)
	if err != nil {
		return j, err
	}
	if err := json.Unmarshal(raw, &j); err != nil {
		return j, fmt.Errorf("limiter journal %s is unreadable: %w; %s", journalPath, err, recoverHint(journalPath))
	}
	return j, nil
}

// Apply journals every override, then writes them. Nothing is written if the journal can't be.
func Apply(journalPath, runID string, overrides []Override) error {
	j := Journal{RunID: runID}
	for _, o := range overrides {
		raw, err := os.ReadFile(o.Path)
		existed := err == nil
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("reading %s before overriding it: %w", o.Path, err)
		}
		j.Entries = append(j.Entries, entryFor(o.Path, raw, existed, o.Content))
	}
	if err := writeJournal(journalPath, j); err != nil {
		return fmt.Errorf("writing limiter journal %s: %w", journalPath, err)
	}
	for _, o := range overrides {
		if err := os.WriteFile(o.Path, o.Content, 0o644); err != nil {
			return fmt.Errorf("writing %s: %w", o.Path, err)
		}
	}
	return nil
}

// Restore resolves the journal at journalPath. No journal is a no-op (nil, nil). The journal is
// deleted only when every entry was restored or skipped.
func Restore(journalPath string) ([]Outcome, error) {
	j, err := readJournal(journalPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		var perr *os.PathError
		if errors.As(err, &perr) {
			return nil, fmt.Errorf("reading limiter journal %s: %w; %s", journalPath, err, recoverHint(journalPath))
		}
		return nil, err
	}
	var out []Outcome
	failed := false
	for i := len(j.Entries) - 1; i >= 0; i-- {
		e := j.Entries[i]
		cur, rerr := os.ReadFile(e.Path)
		if rerr != nil && !errors.Is(rerr, os.ErrNotExist) {
			out = append(out, Outcome{Path: e.Path, Status: "failed", Err: rerr.Error()})
			failed = true
			continue
		}
		if rerr != nil && e.Original == nil {
			// Gone, and it did not exist before the run: already the goal state.
			out = append(out, Outcome{Path: e.Path, Status: "restored"})
			continue
		}
		if rerr != nil || sum(cur) != e.WrittenSHA {
			out = append(out, Outcome{Path: e.Path, Status: "skipped"})
			continue
		}
		var werr error
		if e.Original == nil {
			werr = os.Remove(e.Path)
		} else {
			orig, derr := base64.StdEncoding.DecodeString(*e.Original)
			if derr != nil {
				werr = derr
			} else {
				werr = os.WriteFile(e.Path, orig, 0o644)
			}
		}
		if werr != nil {
			out = append(out, Outcome{Path: e.Path, Status: "failed", Err: werr.Error()})
			failed = true
			continue
		}
		out = append(out, Outcome{Path: e.Path, Status: "restored"})
	}
	if !failed {
		if err := os.Remove(journalPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return out, fmt.Errorf("clearing limiter journal: %w", err)
		}
	}
	return out, nil
}

// Discard deletes the journal WITHOUT restoring anything, for a journal Restore can't use (after
// the player has checked the game folder by hand). It returns the paths the journal listed, when
// it is readable enough to say. No journal is a no-op (nil, nil).
func Discard(journalPath string) ([]string, error) {
	if _, err := os.Stat(journalPath); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	var listed []string
	if j, err := readJournal(journalPath); err == nil {
		for _, e := range j.Entries {
			listed = append(listed, e.Path)
		}
	}
	if err := os.Remove(journalPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return listed, fmt.Errorf("removing limiter journal %s: %w", journalPath, err)
	}
	return listed, nil
}
