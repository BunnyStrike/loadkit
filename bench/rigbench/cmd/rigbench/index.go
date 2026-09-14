// This file backs `rigbench index`. The SQLite run index is a DERIVED
// artifact - internal/store/store.go says so in its own package comment
// ("this is a derived index and may be rebuilt from them at any time") - but
// until this command existed nothing could actually rebuild it: the only two
// writers, plan.Execute and import, both CREATE bundles as they go. A bundle
// pulled from the device to the operator's Mac was therefore evidence that
// `score` could not see.
//
// The metrics come from the bundle's own metrics.json (sealed by Task 1).
// They are deliberately NOT recomputed from frames.csv: that file holds the
// raw adapter format (MangoHud CSV, Cyberpunk frames.csv, Metro res_csv.csv)
// and the manifest does not record which adapter parsed it, so recomputing
// would mean guessing - and a guessed number is exactly what this project
// exists to prevent.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/store"
)

func runIndex(args []string) int {
	// ContinueOnError, never ExitOnError: runIndex is called directly from
	// index_test.go (not through a subprocess), so ExitOnError would make a
	// future test that passes a bad flag os.Exit the whole test binary - every
	// other test in the package reported as "failed to run" with no indication
	// of which one, instead of one clean failure. It also matches runImport /
	// runGamerun, which already parse this way.
	fs := flag.NewFlagSet("index", flag.ContinueOnError)
	storePath := fs.String("store", "index.sqlite", "sqlite index path")
	if err := fs.Parse(args); err != nil {
		// flag already printed the error and the usage block.
		return 2
	}

	dirs := fs.Args()
	if len(dirs) == 0 {
		fmt.Fprintln(os.Stderr, "usage: rigbench index [--store path] <bundle-dir>...")
		return 2
	}

	st, err := store.Open(*storePath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}
	defer st.Close()

	var failed int
	for _, dir := range dirs {
		if err := indexOne(st, dir); err != nil {
			fmt.Fprintf(os.Stderr, "rigbench: %s: %v\n", dir, err)
			failed++
			continue
		}
		fmt.Printf("indexed %s\n", filepath.Base(dir))
	}
	if failed > 0 {
		fmt.Fprintf(os.Stderr, "rigbench: %d of %d bundles not indexed\n", failed, len(dirs))
		return 1
	}
	return 0
}

// indexOne verifies a bundle and records it. Every failure path leaves the
// store untouched for that bundle - a partially-trusted bundle is worse than
// an unindexed one.
func indexOne(st *store.Store, dir string) error {
	if err := bundle.Verify(dir); err != nil {
		return fmt.Errorf("refusing to index an unverifiable bundle: %w", err)
	}
	m, err := bundle.Open(dir)
	if err != nil {
		return err
	}

	mt, err := readBundleMetrics(dir, m)
	if err != nil {
		return err
	}
	if err := st.RecordRun(m, mt); err != nil {
		return err
	}
	return nil
}

// readBundleMetrics resolves a bundle's metrics, distinguishing two very
// different absences. A synthetic workload (7zip, blender, y-cruncher) has no
// frame data at all and the original run recorded a zero Metrics too - zero is
// FAITHFUL there. A capture bundle sealed before metrics.json existed has
// frames.csv but no metrics: recording zeros for it would publish a real-
// looking 0 fps result, so it is refused with the fix spelled out.
func readBundleMetrics(dir string, m bundle.Manifest) (metrics.Metrics, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "metrics.json"))
	if err == nil {
		var mt metrics.Metrics
		if err := json.Unmarshal(raw, &mt); err != nil {
			return metrics.Metrics{}, fmt.Errorf("metrics.json is unreadable: %w", err)
		}
		return mt, nil
	}
	if !os.IsNotExist(err) {
		return metrics.Metrics{}, err
	}

	if _, hasFrames := m.Files["frames.csv"]; hasFrames {
		return metrics.Metrics{}, fmt.Errorf(
			"bundle has frames.csv but no metrics.json, and metrics cannot be recomputed " +
				"(frames.csv is the raw adapter format; the manifest does not record which adapter " +
				"wrote it). Re-run `rigbench import --format <adapter>` on the original capture to " +
				"reseal it with metrics")
	}
	return metrics.Metrics{}, nil
}
