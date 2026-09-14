// Package saveswap does a NON-DESTRUCTIVE swap of a game's save directory so a
// fixed_route can load a rigbench-curated benchmark save without ever losing the
// user's saves. Design: docs/superpowers/specs/2026-07-26-fixed-route-capture-design.md.
//
// Everything is built around ONE invariant:
//
//	the backup path exists  ⟺  a swap is in effect
//	(the user's real saves live in the backup; SaveDir holds rigbench's,
//	 possibly partial)
//
// Every mutation is either an atomic rename or a copy into the not-yet-active
// side, so an interruption at ANY point leaves that invariant true and is fully
// undone by Recover(): remove SaveDir, rename backup -> SaveDir. A crashed
// bench therefore NEVER leaves the user swapped out — the next run calls
// Recover() first and puts their saves back before touching anything else.
//
// Steam Cloud is handled OUTSIDE this package (the runner's step zero): if our
// save were allowed to sync, it would overwrite the user's real saves on every
// device. saveswap only touches the on-disk save dir; guarding cloud is the
// caller's responsibility and must happen before Install and be lifted only
// after Restore.
package saveswap

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// backupSuffix is appended to SaveDir to hold the user's saves during a swap.
// Its presence is the ONLY swap-in-effect signal (no separate marker to get out
// of sync with reality).
const backupSuffix = ".rigbench-benchmark-backup"

// Swapper swaps SaveDir between the user's saves and a curated benchmark save.
type Swapper struct {
	SaveDir string // the game's real save directory (e.g. …/compatdata/<id>/pfx/…/<game>)
	backup  string
}

// New returns a Swapper for a game's save directory. The backup lives beside it
// (same parent → same filesystem → renames are atomic).
func New(saveDir string) *Swapper {
	return &Swapper{SaveDir: saveDir, backup: saveDir + backupSuffix}
}

// InEffect reports whether a swap is currently active.
func (s *Swapper) InEffect() bool {
	_, err := os.Lstat(s.backup)
	return err == nil
}

// Recover undoes a swap (from this run's Restore, or one a crashed run left
// behind). Call it BEFORE anything else, every run. No-op when nothing is
// swapped. This is the ONLY operation that mutates back toward the user's data,
// so both Restore and crash-recovery route through it.
func (s *Swapper) Recover() error {
	if !s.InEffect() {
		return nil
	}
	if err := os.RemoveAll(s.SaveDir); err != nil {
		return fmt.Errorf("saveswap recover: clearing rigbench save %s: %w", s.SaveDir, err)
	}
	if err := os.Rename(s.backup, s.SaveDir); err != nil {
		return fmt.Errorf("saveswap recover: restoring user saves to %s: %w", s.SaveDir, err)
	}
	return nil
}

// Install backs the user's saves aside and installs the curated benchmark save
// (a directory whose contents become the new SaveDir). Recover() runs first so
// a swap never stacks on a crashed one. EVERY Install must be paired with a
// deferred Restore.
func (s *Swapper) Install(curatedDir string) error {
	if err := s.Recover(); err != nil {
		return err
	}
	// Move the user's saves aside (atomic). If they have none, create an empty
	// backup so "backup exists == swap in effect" holds uniformly — Restore then
	// leaves SaveDir empty, i.e. the same no-saves state.
	if _, err := os.Lstat(s.SaveDir); err == nil {
		if err := os.Rename(s.SaveDir, s.backup); err != nil {
			return fmt.Errorf("saveswap: backing up user saves %s: %w", s.SaveDir, err)
		}
	} else if os.IsNotExist(err) {
		if err := os.MkdirAll(s.backup, 0o755); err != nil {
			return fmt.Errorf("saveswap: marking empty backup: %w", err)
		}
	} else {
		return fmt.Errorf("saveswap: stat %s: %w", s.SaveDir, err)
	}
	// Install the curated save into a fresh SaveDir. On failure the backup stays
	// put, so Restore/Recover still returns the user's saves.
	if err := copyTree(curatedDir, s.SaveDir); err != nil {
		return fmt.Errorf("saveswap: installing curated save %s: %w", curatedDir, err)
	}
	return nil
}

// Restore removes rigbench's save and moves the user's saves back. Idempotent —
// call it via `defer` so it runs on success, error, AND panic.
func (s *Swapper) Restore() error { return s.Recover() }

// copyTree recursively copies src (a directory) into dst, creating dst. Files
// are copied byte-for-byte; save formats are opaque, so nothing is interpreted.
func copyTree(src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("curated save %s must be a directory (snapshot of the save dir), not a file", src)
	}
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, e := range entries {
		sp, dp := filepath.Join(src, e.Name()), filepath.Join(dst, e.Name())
		if e.IsDir() {
			if err := copyTree(sp, dp); err != nil {
				return err
			}
			continue
		}
		if err := copyFile(sp, dp); err != nil {
			return err
		}
	}
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
