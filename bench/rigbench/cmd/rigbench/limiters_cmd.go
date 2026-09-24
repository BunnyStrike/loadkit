package main

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"sort"
	"sync"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/limiters"
)

// liftedLimiters is what liftLimiters did: the labels to record, and the game-level keys the
// trigger file must carry (the game layer is not journaled: the trigger file is rendered fresh
// from the template every run and removed afterwards).
type liftedLimiters struct {
	Labels           []string
	TriggerOverrides map[string]string
	GameLevel        bool
}

// liftLimiters applies the recipe's limiters for an uncapped run and returns a restore func that
// is safe to call more than once. The DXVK layer is written only for run_mode "proton".
func liftLimiters(recipe gamerecipe.GameRecipe, plat gamerecipe.Platform, installDir, storePath, runID string, sw *gamerun.StatusWriter) (liftedLimiters, func(), error) {
	var got liftedLimiters
	keys := make([]string, 0, len(recipe.Limiters.GameSettings))
	for k := range recipe.Limiters.GameSettings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	if len(keys) > 0 {
		got.TriggerOverrides = map[string]string{}
		for _, k := range keys {
			got.TriggerOverrides[k] = recipe.Limiters.GameSettings[k]
			got.Labels = append(got.Labels, "game: "+k)
		}
		got.GameLevel = true
	}
	journal := limiters.JournalPath(storePath)
	var overrides []limiters.Override
	if plat.RunMode == "proton" {
		o, err := limiters.DXVKOverride(installDir)
		if err != nil {
			return liftedLimiters{}, func() {}, err
		}
		overrides = append(overrides, o)
		got.Labels = append(got.Labels, o.Label)
	}
	if len(overrides) > 0 {
		if err := limiters.Apply(journal, runID, overrides); err != nil {
			// The journal may already be on disk (a later override write failed): resolve it now so
			// nothing is left half-applied for the next run to trip over.
			if rerr := restoreLimiters(journal, sw); rerr != nil {
				fmt.Fprintln(os.Stderr, "rigbench: WARNING -", rerr)
			}
			return liftedLimiters{}, func() {}, err
		}
	}
	for _, l := range got.Labels {
		sw.Emit("limiter_lifted", l)
	}
	// The signal handler and the normal exit path can both call restore, from different goroutines.
	var once sync.Once
	restore := func() {
		once.Do(func() {
			if err := restoreLimiters(journal, sw); err != nil {
				fmt.Fprintln(os.Stderr, "rigbench: WARNING -", err)
			}
		})
	}
	return got, restore, nil
}

// restoreLimiters resolves a journal, emitting one status event per file.
func restoreLimiters(journalPath string, sw *gamerun.StatusWriter) error {
	out, err := limiters.Restore(journalPath)
	if err != nil {
		sw.Emit("limiter_restore_failed", err.Error())
		return err
	}
	var failed []string
	for _, o := range out {
		switch o.Status {
		case "restored":
			sw.Emit("limiter_restored", o.Path)
		case "skipped":
			sw.Emit("limiter_restore_skipped", o.Path+" changed since the run; left as is")
		default:
			sw.Emit("limiter_restore_failed", o.Path+": "+o.Err)
			failed = append(failed, o.Path)
		}
	}
	if len(failed) > 0 {
		return fmt.Errorf("could not restore %v; run `rigbench limiters restore --store <store>` to retry", failed)
	}
	return nil
}

// runLimiters implements `rigbench limiters restore [--discard] --store <path>`.
func runLimiters(args []string) int {
	if len(args) == 0 || args[0] != "restore" {
		fmt.Fprintln(os.Stderr, "usage: rigbench limiters restore [--discard] --store <index.sqlite path>")
		return 2
	}
	fs := flag.NewFlagSet("limiters restore", flag.ContinueOnError)
	store := fs.String("store", "index.sqlite", "the store whose limiter journal to restore")
	discard := fs.Bool("discard", false, "delete the journal WITHOUT restoring anything (for a journal that can't be read; check the game folder by hand first)")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}
	if *discard {
		journal := limiters.JournalPath(*store)
		listed, err := limiters.Discard(journal)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench limiters restore:", err)
			return 1
		}
		fmt.Printf("rigbench limiters restore: removed %s without restoring anything\n", journal)
		for _, p := range listed {
			fmt.Printf("  it listed %s - check it by hand\n", p)
		}
		return 0
	}
	if err := restoreLimiters(limiters.JournalPath(*store), nil); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0
		}
		fmt.Fprintln(os.Stderr, "rigbench limiters restore:", err)
		return 1
	}
	return 0
}
