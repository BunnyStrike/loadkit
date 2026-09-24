package gamerun

import (
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/bunnystrike/rigbench/internal/collect"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/settings"
	"github.com/bunnystrike/rigbench/internal/steam"
)

// StandalonePlan is a fully-resolved standalone-benchmark run: one game, one
// platform, one ladder, with the install dir already resolved.
type StandalonePlan struct {
	Game       gamerecipe.GameRecipe
	Platform   gamerecipe.Platform
	Ladder     Ladder
	InstallDir string // resolved (no {steamapps} placeholder)
	// ExecPath, when set, runs the benchmark as a direct child process instead
	// of through Steam (resolved - no {home} placeholder). See directexec.go.
	ExecPath string
	// TriggerOverrides are extra trigger-file keys written on top of the template for this run
	// (a recipe's limiters.game_settings under gamerun --uncap). Nil = none.
	TriggerOverrides map[string]string
}

// DefaultStandaloneBenchTimeout is how long a pass waits for the game's own
// result file before giving up.
//
// It was 6 minutes, which was measured-wrong: on 2026-08-03 Alien: Isolation
// took ~15.5 minutes at 1440p on the Steam Machine to launch and write its CSV
// (launch 09:54:28, result 10:10:00), so EVERY pass timed out and the run
// sealed nothing. The same game took ~2.5 minutes in July - consecutive result
// CSVs were 2m23s apart - so a benchmark's duration is not a stable property of
// the game: it moves with resolution, game updates and shader-cache state.
//
// 20 minutes is therefore a ceiling that keeps an unattended run from hanging
// forever, NOT an estimate of how long a benchmark should take. Anything
// approaching it is a real timeout worth investigating. Override per-run with
// `gamerun --bench-timeout`.
const DefaultStandaloneBenchTimeout = 20 * time.Minute

// StandaloneOptions configure a standalone run.
type StandaloneOptions struct {
	ExeName      string        // process substring for is-running/wait-gone (e.g. "AI.exe")
	BenchTimeout time.Duration // max wait for the result file after launch
	// OnPass imports one pass's result file. Injected so the loop is testable
	// and the import stays in package main (like the menu-nav OnPass).
	OnPass func(rung, pass int, resultFile string) error

	// Status, when non-nil, receives a transition per state change - same
	// contract as Execute's ExecOptions.Status (see status.go). This path has
	// no launcher, no modal, and no navigated route (that is the whole point
	// of "standalone"), so it emits a narrower set of events than the
	// menu-nav path: pass_started, launch, capture_window. The per-bundle
	// pass_imported/bundle_sealed pair is emitted by OnPass (cmd/rigbench),
	// which is the only layer that holds the sealed bundle's identity.
	// Nil is the normal case and every Emit call tolerates it.
	Status *StatusWriter

	// Direct runs one direct-exec pass (ExecPath set). Nil means RunDirect.
	Direct DirectRunner
}

func standaloneTriggerPath(installDir, triggerFile string) string {
	return filepath.Join(installDir, triggerFile)
}
func standaloneTemplatePath(installDir, templateFile string) string {
	return filepath.Join(installDir, templateFile)
}

// standaloneNeedsTrigger reports whether ExecuteStandalone must write a
// trigger/settings file for this platform. Most standalone games (Alien:
// Isolation) are armed by writing a settings file derived from a template;
// launch-arg-only games (Source-engine `timedemo`, e.g. Portal 2) have no
// such file - their benchmark is driven entirely by GameRecipe.LaunchArgs -
// so a platform declaring neither TemplateFile nor TriggerFile has nothing
// to write.
func standaloneNeedsTrigger(plat gamerecipe.Platform) bool {
	return plat.TemplateFile != "" || plat.TriggerFile != ""
}

// ExecuteStandalone runs the no-navigation loop: for each rung, write the
// trigger/settings file into the install dir, then for each pass launch the
// benchmark and import its fresh result. Steam-launched games (Proton + DRM)
// are started via steam and awaited by polling result_glob; a recipe with
// exec_path runs the binary as a direct child - a non-zero exit fails the pass
// immediately with the binary's own reason line. No Driver, no route.
func ExecuteStandalone(p StandalonePlan, o StandaloneOptions) (Summary, error) {
	var sum Summary
	if o.BenchTimeout == 0 {
		o.BenchTimeout = DefaultStandaloneBenchTimeout
	}
	direct := p.ExecPath != ""
	needsTrigger := standaloneNeedsTrigger(p.Platform)
	tmpl := standaloneTemplatePath(p.InstallDir, p.Platform.TemplateFile)
	trigger := standaloneTriggerPath(p.InstallDir, p.Platform.TriggerFile)

	for ri, rung := range p.Ladder.Rungs {
		sum.Rungs++
		// StopGame, not a bare Close: a game that survives steam://close makes
		// every launch below a no-op against an already-running process. A
		// direct child is always awaited or killed by RunDirect instead.
		if !direct {
			if err := steam.StopGame(p.Game.AppID, o.ExeName); err != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d: %v", ri, err))
				continue
			}
		}
		// Trigger written once per rung (settings = rung). Launch-arg-only games
		// (no template/trigger file declared, e.g. Portal 2's timedemo) skip this
		// write entirely - the rung's settings are still recorded by OnPass.
		if needsTrigger {
			if _, err := settings.WriteKeyValueWith(tmpl, trigger, p.Game.SettingsMap, rung, p.TriggerOverrides); err != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d settings: %v", ri, err))
				continue
			}
		}
		for pass := 1; pass <= p.Game.Passes; pass++ {
			// A new pass is being attempted, whether or not the launch below
			// actually succeeds - this is the "pass_started" boundary.
			o.Status.Emit("pass_started", fmt.Sprintf("rung %d pass %d", ri, pass))
			if direct {
				resultFile, err := runDirectPass(p, o)
				if err != nil {
					sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d %v", ri, pass, err))
					continue
				}
				importStandalonePass(&sum, o, ri, pass, resultFile)
				continue
			}
			started := time.Now()
			var launchErr error
			if len(p.Game.LaunchArgs) > 0 {
				launchErr = steam.LaunchArgs(p.Game.AppID, p.Game.LaunchArgs)
			} else {
				launchErr = steam.Launch(p.Game.AppID)
			}
			if launchErr != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d launch: %v", ri, pass, launchErr))
				continue
			}
			o.Status.Emit("launch", p.Game.ID)
			// There is no menu-nav or route to drive here - the game's own
			// built-in benchmark runs entirely unobserved from this point until
			// its result file appears below, exactly like the menu-nav path's
			// "capture_window" boundary.
			o.Status.Emit("capture_window", "")
			resultFile, err := waitForStandaloneResult(p.InstallDir, p.Platform.ResultGlob, started, o.ExeName, o.BenchTimeout)
			if err != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d result: %v", ri, pass, err))
			} else {
				importStandalonePass(&sum, o, ri, pass, resultFile)
			}
			// A game left running here poisons every remaining pass, so a
			// failure to stop it is recorded rather than ignored - that silent
			// swallow is what made the 2026-08-03 stall invisible.
			if err := steam.StopGame(p.Game.AppID, o.ExeName); err != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d stop: %v", ri, pass, err))
				o.Status.Emit("stop_failed", err.Error())
				break // later passes cannot succeed against a running game
			}
		}
	}
	if !direct {
		_ = steam.StopGame(p.Game.AppID, o.ExeName)
	}
	if needsTrigger {
		_ = os.Remove(trigger) // un-arm the benchmark: leave the game as the operator had it
	}
	return sum, nil
}

// importStandalonePass hands one pass's result file to OnPass and records the
// outcome. As in the menu-nav path, pass_imported/bundle_sealed are emitted by
// OnPass itself (cmd/rigbench), the only layer holding the sealed bundle's id.
func importStandalonePass(sum *Summary, o StandaloneOptions, ri, pass int, resultFile string) {
	if o.OnPass == nil {
		return
	}
	if err := o.OnPass(ri, pass, resultFile); err != nil {
		sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d import: %v", ri, pass, err))
		return
	}
	sum.Passes++
}

// waitForStandaloneResult polls until a fresh result file (mtime >= started)
// matching glob appears in installDir, then confirms the game has exited (the
// benchmark completed) before returning. Times out otherwise.
func waitForStandaloneResult(installDir, glob string, started time.Time, exeName string, timeout time.Duration) (string, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if f, err := collect.NewestMatch(installDir, glob, started); err == nil {
			// Result exists; give the game a moment to finish + exit on its own.
			_ = steam.WaitGone(exeName, 30*time.Second)
			return f, nil
		}
		time.Sleep(5 * time.Second)
	}
	return "", fmt.Errorf("no standalone result matching %q in %s within %s", glob, installDir, timeout)
}
