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

// nonCaptureSteps returns distilled's steps minus its trailing "capture:"
// step. Distill always appends exactly one capture step last (see
// internal/routeauthor.Distill); a re-run must relaunch, drive back to the
// checkpoint, and judge it directly via screendetect.Match (for the Diff
// score Calibrate needs) rather than sit through the measured capture
// window, which exists only to feed MangoHud on the REAL discovery run.
func nonCaptureSteps(distilled route.Route) []route.Step {
	steps := make([]route.Step, 0, len(distilled.Steps))
	for _, s := range distilled.Steps {
		if _, isCapture, _ := route.IsCapture(s.Token); isCapture {
			continue
		}
		steps = append(steps, s)
	}
	return steps
}

// rerunCheckpoint replays the distilled route's pre-capture steps once —
// quit, relaunch, drive the non-capture steps through the runner (which
// itself asserts the trailing expect:<checkpoint> step with the route's own
// recovery/retries, exactly as a real fixed_route pass would), then take one
// final clean screenshot and score it directly against the checkpoint
// signature with screendetect.Match — and reports the outcome as a
// routeauthor.RerunResult. This is a THIN integration wrapper: it never
// decides reproducibility itself (that is internal/routeauthor.Calibrate's
// job over the []RerunResult this is called N times to build); a re-run that
// fails to reach or judge the checkpoint for ANY reason (quit, relaunch,
// drive, capture, or match error) is reported as {Present: false} — a failed
// re-reach is a legitimate "not reproducible" signal, not a crash.
func rerunCheckpoint(distilled route.Route, cp gamerecipe.Checkpoint, refDir, appid, process, socketPath, shotDir string) routeauthor.RerunResult {
	if err := stopGame(appid, process); err != nil {
		return routeauthor.RerunResult{Present: false}
	}
	if err := steam.Launch(appid); err != nil {
		return routeauthor.RerunResult{Present: false}
	}

	driver := newDeviceDriver(socketPath)
	sig := signatureFromCheckpoint(cp, refDir)
	replay := route.Route{Name: distilled.Name, Steps: nonCaptureSteps(distilled)}
	opts := gamerun.RunOptions{Checkpoints: map[string]screendetect.Signature{cp.Name: sig}}
	if err := gamerun.RunRoute(driver, replay, opts); err != nil {
		return routeauthor.RerunResult{Present: false}
	}

	shot, err := captureShot(shotDir, "rerun-"+cp.Name)
	if err != nil {
		return routeauthor.RerunResult{Present: false}
	}
	present, score, err := screendetect.Match(shot, sig)
	if err != nil {
		return routeauthor.RerunResult{Present: false}
	}
	return routeauthor.RerunResult{Present: present, Diff: score}
}
