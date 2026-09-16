// This file backs the slice-4 continuation of `rigbench route nav`: after G4
// accepts a scene candidate, author its determinism checkpoint, distill the
// nav session into a fixed route, and (optionally) prove reproducibility by
// replaying the distilled route's reach path N times and comparing the
// checkpoint against a fresh reference each time. The reproducibility
// DECISION (proven/unproven + calibrated threshold) lives entirely in the
// already-tested internal/routeauthor.Calibrate — everything here is thin
// integration wiring: turning a gamerecipe.Checkpoint into a
// screendetect.Signature, and driving one re-run of the game through the
// existing runner + capture + match primitives.
package main

import (
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/routeauthor"
	"github.com/bunnystrike/rigbench/internal/screendetect"
	"github.com/bunnystrike/rigbench/internal/steam"
)

// signatureFromCheckpoint builds a screendetect.Signature from an emitted
// gamerecipe.Checkpoint, resolving Reference against dir — the same
// resolution gamerun_cmd.go's buildCheckpointSignatures applies for a
// committed recipe's checkpoints, reused here for an in-progress candidate
// checkpoint whose reference PNG AuthorCheckpoint wrote into dir.
func signatureFromCheckpoint(cp gamerecipe.Checkpoint, dir string) screendetect.Signature {
	return screendetect.Signature{
		Name:        cp.Name,
		Reference:   filepath.Join(dir, cp.Reference),
		Region:      cp.Region,
		Threshold:   cp.Threshold,
		Aspect:      cp.Aspect,
		NormalizeTo: cp.NormalizeTo,
	}
}

// parseRegionFlag parses a "--checkpoint-region" flag value: exactly 4
// comma-separated floats (x0,y0,x1,y1). Any other count, or a non-numeric
// field, is an error.
func parseRegionFlag(s string) ([4]float64, error) {
	parts := strings.Split(s, ",")
	if len(parts) != 4 {
		return [4]float64{}, fmt.Errorf("region %q: want 4 comma-separated floats x0,y0,x1,y1, got %d field(s)", s, len(parts))
	}
	var r [4]float64
	for i, p := range parts {
		v, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil {
			return [4]float64{}, fmt.Errorf("region %q: field %d (%q): %w", s, i, p, err)
		}
		r[i] = v
	}
	return r, nil
}

// rerunSanityCeiling is a generous "clearly the same scene" bound on the raw
// screendetect diff score, far looser than any calibrated (or provisional)
// checkpoint threshold. It exists only to catch a wildly-wrong re-reach (the
// route drove somewhere else entirely, score ~0.9) — anything at or below it
// is treated as a legitimate re-render of the SAME scene, however noisy, and
// its raw Diff is handed to Calibrate to decide the real threshold.
const rerunSanityCeiling = 0.25

// reachOnlySteps returns distilled's steps with BOTH the trailing
// "expect:<checkpoint>" step and the "capture:<n>" step stripped, keeping only
// the pre-capture input/wait/camera tokens that drive TO the vantage. Distill
// always appends exactly one expect: step (gated at the checkpoint's
// PROVISIONAL threshold, DefaultUnprovenThreshold — see
// internal/routeauthor.Distill) followed by one capture: step. A calibration
// re-run must not gate on that provisional threshold: rerunCheckpoint drives
// these reach-only steps, then measures the RAW diff itself via
// screendetect.Match so Calibrate sees an honest score instead of a hard
// RunRoute failure whenever a genuine re-render lands above 0.05.
func reachOnlySteps(distilled route.Route) []route.Step {
	steps := make([]route.Step, 0, len(distilled.Steps))
	for _, s := range distilled.Steps {
		if _, isExpect := route.IsExpect(s.Token); isExpect {
			continue
		}
		if _, isCapture, _ := route.IsCapture(s.Token); isCapture {
			continue
		}
		steps = append(steps, s)
	}
	return steps
}

// rerunVerdict turns one screendetect.Match outcome into a
// routeauthor.RerunResult, decoupled from any calibrated or provisional
// threshold: matchErr != nil (the drive/capture/match step itself failed)
// reports {Present: false} — a failed re-reach is a legitimate
// "not reproducible" signal, not a crash. Otherwise Present is decided solely
// by rerunSanityCeiling, a bound far looser than any real checkpoint
// threshold, and Diff always carries the raw score so
// internal/routeauthor.Calibrate sees the true re-render noise rather than a
// value pre-filtered by a threshold it hasn't computed yet.
func rerunVerdict(score float64, matchErr error) routeauthor.RerunResult {
	if matchErr != nil {
		return routeauthor.RerunResult{Present: false}
	}
	return routeauthor.RerunResult{Present: score <= rerunSanityCeiling, Diff: score}
}

// rerunCheckpoint replays the distilled route's REACH-ONLY steps once — quit,
// relaunch, drive to the vantage via reachOnlySteps (no expect: gate, so
// render noise alone can never hard-fail the drive), then take one clean
// screenshot and score it directly against the checkpoint signature with
// screendetect.Match, and hand the raw score to rerunVerdict. This is a THIN
// integration wrapper: it never decides reproducibility itself (that is
// internal/routeauthor.Calibrate's job over the []RerunResult this is called N
// times to build); a re-run that fails to reach or capture the checkpoint for
// ANY reason (quit, relaunch, drive, or capture error) is reported as
// {Present: false} before rerunVerdict is even consulted.
func rerunCheckpoint(distilled route.Route, cp gamerecipe.Checkpoint, refDir, appid, process, socketPath, shotDir string) routeauthor.RerunResult {
	if err := stopGame(appid, process); err != nil {
		return routeauthor.RerunResult{Present: false}
	}
	if err := steam.Launch(appid); err != nil {
		return routeauthor.RerunResult{Present: false}
	}

	driver := newDeviceDriver(socketPath)
	sig := signatureFromCheckpoint(cp, refDir)
	replay := route.Route{Name: distilled.Name, Steps: reachOnlySteps(distilled)}
	if err := gamerun.RunRoute(driver, replay, gamerun.RunOptions{}); err != nil {
		return routeauthor.RerunResult{Present: false}
	}

	shot, err := captureShot(shotDir, "rerun-"+cp.Name)
	if err != nil {
		return routeauthor.RerunResult{Present: false}
	}
	_, score, err := screendetect.Match(shot, sig)
	return rerunVerdict(score, err)
}
