// Package collect finds a benchmark-mode game's own result files after a pass.
// Benchmark-mode games write their result to a timestamped dir (Cyberpunk:
// benchmarkResults/benchmark_<ts>/{frames.csv,summary.json}); the collector
// returns the newest one created at/after the pass start, so a prior pass's
// result is never mistaken for this one.
package collect

import (
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// Result names a completed benchmark result.
type Result struct {
	Dir         string
	FramesCSV   string
	SummaryJSON string
	ModTime     time.Time
}

// Newest returns the newest result dir under resultDir whose mtime is at/after
// `after` and which contains both frames.csv and summary.json.
func Newest(resultDir string, after time.Time) (Result, error) {
	entries, err := os.ReadDir(resultDir)
	if err != nil {
		return Result{}, err
	}
	var best Result
	found := false
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		// mtime must be at/after the pass start (allow a small skew back).
		if info.ModTime().Before(after.Add(-2 * time.Second)) {
			continue
		}
		dir := filepath.Join(resultDir, e.Name())
		frames := filepath.Join(dir, "frames.csv")
		summary := filepath.Join(dir, "summary.json")
		if !fileExists(frames) || !fileExists(summary) {
			continue // incomplete — skip
		}
		if !found || info.ModTime().After(best.ModTime) {
			best = Result{Dir: dir, FramesCSV: frames, SummaryJSON: summary, ModTime: info.ModTime()}
			found = true
		}
	}
	if !found {
		return Result{}, fmt.Errorf("collect: no complete benchmark result in %s at/after %s", resultDir, after.Format(time.RFC3339))
	}
	return best, nil
}

func fileExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && !info.IsDir()
}

// NewestMatch returns the path of the newest file in dir matching glob whose
// mtime is at/after `after` (minus a 2s skew, matching Newest). Used by the
// standalone-benchmark path, where a game writes a single result file rather
// than the frames.csv+summary.json pair Newest expects. Errors if nothing
// matches (the caller treats that as "no result yet" and keeps waiting, or
// times out).
func NewestMatch(dir, glob string, after time.Time) (string, error) {
	matches, err := filepath.Glob(filepath.Join(dir, glob))
	if err != nil {
		return "", err
	}
	cutoff := after.Add(-2 * time.Second)
	var best string
	var bestMod time.Time
	for _, m := range matches {
		fi, err := os.Stat(m)
		if err != nil || fi.IsDir() {
			continue
		}
		if fi.ModTime().Before(cutoff) {
			continue
		}
		if best == "" || fi.ModTime().After(bestMod) {
			best, bestMod = m, fi.ModTime()
		}
	}
	if best == "" {
		return "", fmt.Errorf("collect: no file matching %q in %s at/after %s", glob, dir, after.Format(time.RFC3339))
	}
	return best, nil
}
