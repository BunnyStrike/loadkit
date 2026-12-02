package gamerun

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/collect"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/screendetect"
	"github.com/bunnystrike/rigbench/internal/settings"
	"github.com/bunnystrike/rigbench/internal/steam"
)

// Ladder is a game's set of settings rungs to sweep.
type Ladder struct {
	Game  string          `yaml:"game"`
	Rungs []settings.Rung `yaml:"rungs"`
}

// LoadLadder reads a ladder file.
func LoadLadder(path string) (Ladder, error) {
	var l Ladder
	b, err := os.ReadFile(path)
	if err != nil {
		return l, err
	}
	if err := yaml.Unmarshal(b, &l); err != nil {
		return l, fmt.Errorf("ladder %s: %w", path, err)
	}
	if l.Game == "" {
		return l, fmt.Errorf("ladder %s: missing game", path)
	}
	if len(l.Rungs) == 0 {
		return l, fmt.Errorf("ladder %s: no rungs", path)
	}
	return l, nil
}

// ExpandPath resolves {prefix} and {userprofile} placeholders in a recipe path.
func ExpandPath(template, prefix, userprofile string) string {
	s := strings.ReplaceAll(template, "{prefix}", prefix)
	s = strings.ReplaceAll(s, "{userprofile}", userprofile)
	return s
}

// ExpandHome resolves the {home} placeholder (the runner user's home directory)
// in a recipe path. Native non-Steam binaries (superbench) need a home-relative
// install dir that works on every device without hard-coding a username.
func ExpandHome(template, home string) string {
	return strings.ReplaceAll(template, "{home}", home)
}

// Plan is a fully-resolved run: one game, one platform, one ladder.
type Plan struct {
	Game     gamerecipe.GameRecipe
	Platform gamerecipe.Platform
	Ladder   Ladder
	Routes   map[string]route.Route
	Prefix   string // resolved Proton prefix (or "" on native)
}

// ExecOptions configure a run.
type ExecOptions struct {
	ExeName      string                                                        // process substring for is-running (e.g. "Cyberpunk2077.exe")
	LoadTimeout  time.Duration                                                 // wait for the game to reach a drivable state
	BenchTimeout time.Duration                                                 // max wait for a benchmark result to appear
	OnPass       func(rung int, pass int, framesCSV, summaryJSON string) error // import hook
	Runner       func(d Driver, r route.Route, o RunOptions) error             // = RunRoute (injectable for tests)

	// Modals is the active platform's signature map (name -> signature), passed
	// into every route's RunOptions so dismiss:<name> steps can detect and
	// clear blocking dialogs.
	Modals map[string]screendetect.Signature

	// Checkpoints is the active platform's checkpoint signature map (name ->
	// signature), passed into every route's RunOptions so expect:<name> steps
	// can assert a menu/tab is actually on screen before proceeding.
	Checkpoints map[string]screendetect.Signature

	// LauncherSignature, when set, drives a detection-gated launcher clear in
	// launchToMenu: send Launcher.Clear only while the launcher is visible on
	// screen, retrying across its load window and stopping when it disappears.
	// Nil falls back to the pre-detection fixed-wait-then-single-clear.
	LauncherSignature *screendetect.Signature

	// LauncherProcess, when set, is pkill'd at the start of each launchToMenu to
	// clear a stale launcher (e.g. "REDprelauncher") so instances don't pile up
	// across passes when a clear misses.
	LauncherProcess string

	// Status, when non-nil, receives a transition per state change so a client
	// that is NOT watching the process (Loadkit, which must suspend its own
	// renderer during capture; the controller-side operator console) can follow
	// the run. Nil is the normal case and every Emit call tolerates it.
	Status *StatusWriter
}

// Summary reports what ran.
type Summary struct {
	Rungs    int
	Passes   int
	Failures []string
	// VersionMismatches records a WARNING (not a failure - the run is not
	// aborted) each time a pass's actual game version (read from its
	// summary.json) differed from the recipe's declared
	// GameRecipe.RouteGameVersion. Kept separate from Failures so a route
	// version drift is visibly distinct from an actual run failure.
	VersionMismatches []string
}

// Execute runs the nested loop. This is the [ON-DEVICE] integration; its pure
// helpers (ExpandPath, LoadLadder) are unit-tested, and Task 8 exercises the
// live path end to end. Real launch/quit go through package steam; the actual
// menu drive goes through the Driver + Runner.
func Execute(p Plan, d Driver, o ExecOptions) (Summary, error) {
	var sum Summary
	if o.Runner == nil {
		o.Runner = RunRoute
	}
	if o.LoadTimeout == 0 {
		o.LoadTimeout = 2 * time.Minute
	}
	if o.BenchTimeout == 0 {
		o.BenchTimeout = 4 * time.Minute
	}

	benchRoute, ok := p.Routes[p.Platform.Route]
	if !ok {
		return sum, fmt.Errorf("gamerun: route %q not found", p.Platform.Route)
	}
	settingsFile := ExpandPath(p.Platform.SettingsFile, p.Prefix, "")
	resultDir := ExpandPath(p.Platform.ResultDir, p.Prefix, "")

	warnIfLauncherNeedsDesktop(p)

	for ri, rung := range p.Ladder.Rungs {
		sum.Rungs++
		// 1. write settings for this rung (game must be stopped so the write is
		//    not clobbered on exit; the executor closes it before writing).
		_ = steam.Close(p.Game.AppID)
		_ = steam.WaitGone(o.ExeName, 30*time.Second)
		if _, err := settings.Write(settingsFile, p.Game.SettingsMap, rung); err != nil {
			sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d settings: %v", ri, err))
			continue
		}

		// 2. launch + reach a drivable state (launcher clear, splash), then run
		//    the benchmark route for each pass.
		for pass := 1; pass <= p.Game.Passes; pass++ {
			// A new pass is being attempted, whether or not launchToMenu below
			// actually succeeds - this is the "pass_started" boundary, fired
			// BEFORE the launch attempt so a client reading the file after the
			// fact sees "a pass began" rather than nothing at all if the launch
			// fails. Normalized to match ExecuteStandalone/ExecuteFixedRoute,
			// which fire it at this same point in their own pass loops.
			o.Status.Emit("pass_started", fmt.Sprintf("rung %d pass %d", ri, pass))
			if err := launchToMenu(p, d, o); err != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d launch: %v", ri, pass, err))
				break
			}
			started := time.Now()
			if err := o.Runner(d, benchRoute, benchRunOptions(o)); err != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d route: %v", ri, pass, err))
				_ = steam.Close(p.Game.AppID)
				_ = steam.WaitGone(o.ExeName, 30*time.Second)
				continue
			}
			// The route finished driving the game into its own benchmark; the
			// game is now measuring on its own, unobserved, until its result file
			// appears below.
			o.Status.Emit("capture_window", "")
			// 3. wait for the game's own result to appear, then import it.
			res, err := waitForResult(resultDir, started, o.BenchTimeout)
			if err != nil {
				sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d result: %v", ri, pass, err))
			} else {
				if msg := checkRouteGameVersion(p, res.SummaryJSON); msg != "" {
					fmt.Fprintln(os.Stderr, msg)
					sum.VersionMismatches = append(sum.VersionMismatches, msg)
				}
				if o.OnPass != nil {
					if err := o.OnPass(ri, pass, res.FramesCSV, res.SummaryJSON); err != nil {
						sum.Failures = append(sum.Failures, fmt.Sprintf("rung %d pass %d import: %v", ri, pass, err))
					} else {
						sum.Passes++
						// pass_imported/bundle_sealed are emitted by OnPass itself
						// (cmd/rigbench), not here: they must carry the sealed
						// bundle's real run id and bundle hash, which only that
						// closure - the one holding doImport's returned manifest -
						// can supply. See runFixedPass for the same note.
					}
				}
			}
			// benchmark returns to the result screen; the next pass relaunches
			// clean, so close between passes for a cold, comparable start.
			_ = steam.Close(p.Game.AppID)
			_ = steam.WaitGone(o.ExeName, 30*time.Second)
		}
	}
	_ = steam.Close(p.Game.AppID)
	return sum, nil
}

// benchRunOptions builds the RunOptions for a benchmark route run. Extracted so
// the Modals pass-through is unit-testable without Execute's device path.
func benchRunOptions(o ExecOptions) RunOptions {
	return RunOptions{Modals: o.Modals, Checkpoints: o.Checkpoints}
}

// launchToMenu launches the game and drives it to the drivable main menu:
// steam://rungameid, clear the launcher (recipe.Launcher.Clear, e.g. btn:a),
// pass the "PRESS TO CONTINUE" splash (btn:start), and wait. Verified sequence
// (the findings log 2026-07-23). Screenshots are saved for evidence via d.Shoot.
func launchToMenu(p Plan, d Driver, o ExecOptions) error {
	// Clean slate: a launcher left over from a prior pass (e.g. a clear that
	// missed) would otherwise accumulate and can bog the box down.
	killStaleLauncher(o)
	if err := steam.Launch(p.Game.AppID); err != nil {
		return err
	}
	// Status-file writes are best-effort by design (see StatusWriter's doc
	// comment): a benchmark that dies because it could not write a progress
	// file is strictly worse than one that runs unobserved, so every Emit
	// return is deliberately ignored at every call site below and throughout
	// this package.
	o.Status.Emit("launch", p.Game.ID)
	// Do NOT re-launch as a "nudge": during the launcher phase the game exe
	// (o.ExeName) is not yet running, so an IsRunning(o.ExeName) check would
	// always be false and fire a second steam://rungameid, spawning a duplicate
	// launcher (observed on hardware: piled-up REDlauncher / "loading twice").
	if p.Game.Launcher.Clear != "" {
		if o.LauncherSignature != nil {
			// Detection-gated: click Play only while the launcher is on screen.
			clearLauncher(d, p.Game.Launcher.Clear, *o.LauncherSignature)
		} else {
			// Fallback (no signature): a fixed wait then a single blind clear.
			time.Sleep(35 * time.Second)
			_ = d.Send(p.Game.Launcher.Clear)
			time.Sleep(45 * time.Second)
		}
		// Only genuinely reached when this recipe actually has a launcher to
		// clear - a recipe with no Launcher.Clear never had one on screen.
		o.Status.Emit("launcher_cleared", "")
	} else {
		time.Sleep(35 * time.Second)
	}
	// Pass the "PRESS [Start] TO CONTINUE" splash (wants Start, not A). This is
	// the one blocking screen Execute itself dismisses; the finer-grained
	// dismiss:<name> modals a route drives through (route.Route steps run via
	// o.Runner) are handled inside RunRoute's own dismiss guard, a different
	// file this package's Status field does not reach into.
	_ = d.Shoot("pre-continue")
	_ = d.Send("btn:start")
	o.Status.Emit("modal_dismissed", "continue_splash")
	time.Sleep(3 * time.Second)
	_ = d.Shoot("main-menu")
	return nil
}

// clearLauncher waits for the launcher to appear, then sends clear (e.g. btn:a)
// repeatedly WHILE the launcher is on screen, stopping the moment it disappears
// (the game is loading). This is robust to the launcher's Play button not being
// focused at the instant of the first press - it keeps pressing across the
// launcher's interactive window - and safe, because it presses only while the
// launcher is confirmed present, never into the game menu behind it. If the
// launcher is never detected (screenshot backend broken, or it never appears),
// a single blind clear is sent as a fallback so the clear is not silently
// skipped.
func clearLauncher(d Driver, clear string, sig screendetect.Signature) {
	deadline := time.Now().Add(120 * time.Second)
	sawLauncher := false
	for time.Now().Before(deadline) {
		if launcherVisible(d, sig) {
			sawLauncher = true
			_ = d.Send(clear)
			time.Sleep(3 * time.Second)
			continue
		}
		if sawLauncher {
			return // saw it, now gone -> cleared, game loading
		}
		time.Sleep(2 * time.Second) // not up yet
	}
	if !sawLauncher {
		_ = d.Send(clear) // never detected it; blind fallback
		time.Sleep(45 * time.Second)
	}
}

// launcherVisible reports whether the launcher signature matches the current
// screen. A capture/detect failure (or no screenshot backend) reports false.
func launcherVisible(d Driver, sig screendetect.Signature) bool {
	shot, err := d.Capture()
	if err != nil || shot == "" {
		return false
	}
	present, _, err := screendetect.Match(shot, sig)
	if err != nil {
		return false
	}
	return present
}

// killStaleLauncher best-effort kills a lingering launcher process before a
// relaunch. No-op when unconfigured; a failed/empty kill (nothing to kill) is
// the common case and ignored.
func killStaleLauncher(o ExecOptions) {
	if o.LauncherProcess == "" {
		return
	}
	_ = exec.Command("pkill", "-9", "-f", o.LauncherProcess).Run()
}

// checkRouteGameVersion reads the actual game version out of a pass's
// summary.json and compares it against the recipe's declared
// GameRecipe.RouteGameVersion. A route is authored against a specific game
// version; a patch can move menus and silently break navigation, so a
// mismatch is worth a loud warning even though it does not fail the run.
// Returns "" when there is nothing to warn about: RouteGameVersion is empty
// (recipe hasn't declared one - skip silently), the result isn't a Cyberpunk
// summary (only that format's version field is understood today), the
// summary can't be read/parsed (best-effort - the run's actual result import
// already handles read/parse failures with its own error), or the versions
// match.
func checkRouteGameVersion(p Plan, summaryJSON string) string {
	if p.Game.RouteGameVersion == "" || p.Game.ResultFormat != "cyberpunk" {
		return ""
	}
	f, err := os.Open(summaryJSON)
	if err != nil {
		return ""
	}
	defer f.Close()
	s, err := capture.ParseCyberpunkSummary(f)
	if err != nil {
		return ""
	}
	if !versionMismatch(p.Game.RouteGameVersion, s.Data.GameVersion) {
		return ""
	}
	return fmt.Sprintf(
		"WARNING: %s route was authored for version %s but the game reported %s; "+
			"if navigation misbehaved, the game likely patched and the route needs re-authoring.",
		p.Game.ID, p.Game.RouteGameVersion, s.Data.GameVersion)
}

// versionMismatch is the pure comparison checkRouteGameVersion is built on:
// an empty want means the recipe has not declared a route_game_version yet,
// which is never a mismatch (not all recipes will declare one).
func versionMismatch(want, got string) bool {
	if want == "" {
		return false
	}
	return want != got
}

// warnIfLauncherNeedsDesktop logs a loud, non-fatal warning when the recipe's
// launcher only works in SteamOS desktop mode but the live session is game
// mode (gamescope). It does not attempt to switch modes -
// mode-switching orchestration is future work.
func warnIfLauncherNeedsDesktop(p Plan) {
	if !p.Game.Launcher.NeedsDesktop {
		return
	}
	info, err := platform.Detect(os.DirFS("/"))
	if err != nil || info.Session != "gamescope" {
		return
	}
	fmt.Fprintf(os.Stderr,
		"WARNING: %s's launcher (%s) needs SteamOS desktop mode, but this session is game mode (gamescope); "+
			"launching may fail or hang. Switch to desktop mode manually before running this game - "+
			"mode-switching orchestration is not yet automated.\n",
		p.Game.ID, p.Game.Launcher.Name)
}

func waitForResult(resultDir string, started time.Time, timeout time.Duration) (collect.Result, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if r, err := collect.Newest(resultDir, started); err == nil {
			return r, nil
		}
		time.Sleep(3 * time.Second)
	}
	return collect.Result{}, fmt.Errorf("no benchmark result in %s within %s", resultDir, timeout)
}
