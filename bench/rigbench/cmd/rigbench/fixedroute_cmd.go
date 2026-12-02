// This file backs the fixed_route path of `rigbench gamerun` (recipe Kind ==
// KindFixedRoute): benchmarking a game with NO built-in benchmark by loading a
// rigbench-curated save, holding a deterministic camera over a busy scene while
// MangoHud logs, slicing that window, and importing it (capture_source=imported).
// The orchestration + save-swap/cloud safety protocol lives in
// internal/gamerun.ExecuteFixedRoute; this file supplies its device hooks.
//
// MangoHud arming: a Proton game has no Feral extra-environment.sh, and Steam
// clobbers on-disk config while running, so we do NOT flip anything — the
// operator sets the game's Steam launch options ONCE to
//
//	MANGOHUD=1 MANGOHUD_CONFIG=output_folder=<logdir>,log_interval=0,autostart_log=1,fps_limit=0 %command%
//
// and the runner ASSERTS a fresh log appeared after launch (FindLog errors loudly
// if it did not — i.e. the launch options were not set).
package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/saveswap"
	"github.com/bunnystrike/rigbench/internal/steam"
)

// stopGame stops the game and waits for it to actually be gone. steam://close is
// unreliable for some titles (Spider-Man Remastered ignores it), so if the
// process is still up after the graceful window, force it with pkill. Without
// this, a lingering instance makes the NEXT pass's launch a no-op and every
// subsequent pass benches one continuous session.
func stopGame(appid, process string) error {
	_ = steam.Close(appid)
	if steam.WaitGone(process, 20*time.Second) == nil {
		return nil
	}
	_ = exec.Command("pkill", "-f", process).Run()
	return steam.WaitGone(process, 15*time.Second)
}

// fixedRouteCmdOpts bundles everything the fixed_route dispatch needs from the
// gamerun command, so runFixedRouteGamerun has a clean signature.
type fixedRouteCmdOpts struct {
	recipeDir, routeDir, prefix      string
	devID, platID, bundleRoot, store string
	socketPath, mangohudLogs         string
	buildID, settings                string
	passes                           int
	curatedIsMine, steamOffline      bool
	skipSwap                         bool
	// cacheWarmed carries the operator's --cache-warmed claim through to this
	// path's OnPass importOptions (see fixedRoutePassImportOptions below). It
	// MUST be threaded explicitly rather than left to its zero value: whether
	// the shader cache was already warm is not something a fixed_route pass
	// can observe or infer - it is exactly the kind of claim the flag's own
	// help text calls out. Before this field existed, --cache-warmed was
	// accepted by the gamerun flag set (gamerun_cmd.go) and then silently
	// discarded here: it never reached doImport, so cache_warmed sealed false
	// in every fixed_route bundle regardless of what the operator asserted,
	// and internal/score/aggregate.go quietly excluded the run from scoring
	// with no diagnostic pointing at why.
	//
	// NOTE: cache_warmed is only one of two gates aggregate.go checks; the
	// other is Primed, which this path correctly does NOT set (see
	// fixedRoutePassImportOptions - it stays at its zero value, false, by
	// design, per the findings log). Recording this claim does not by itself make
	// a fixed_route run scoreable.
	cacheWarmed bool
	ambientC    *float64
	recorder    passRecorder
	// status is the shared status-file writer constructed once in runGamerun
	// (nil unless --status-file was passed); see ExecuteFixedRoute's own
	// Status field doc for the events this recipe kind emits.
	status *gamerun.StatusWriter
}

// pickAccountDir returns the single all-digits (STEAMID64) folder among names.
// A game's save lives under Documents/<game>/<STEAMID64>/, beside noise dirs
// like "Screenshots"; the account folder is the numeric one. Zero or more than
// one is an error — the runner must never GUESS which folder holds the saves it
// is about to swap.
func pickAccountDir(names []string) (string, error) {
	var hits []string
	for _, n := range names {
		if isAllDigits(n) {
			hits = append(hits, n)
		}
	}
	switch len(hits) {
	case 1:
		return hits[0], nil
	case 0:
		return "", fmt.Errorf("no STEAMID64 (all-digits) account folder found among %v", names)
	default:
		return "", fmt.Errorf("ambiguous account folders %v; specify which holds the saves", hits)
	}
}

func isAllDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// resolveAccountSaveDir resolves the STEAMID64 save directory under parent.
func resolveAccountSaveDir(parent string) (string, error) {
	entries, err := os.ReadDir(parent)
	if err != nil {
		return "", fmt.Errorf("reading save parent %s: %w", parent, err)
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() {
			names = append(names, e.Name())
		}
	}
	acct, err := pickAccountDir(names)
	if err != nil {
		return "", fmt.Errorf("resolving account save dir under %s: %w", parent, err)
	}
	return filepath.Join(parent, acct), nil
}

// newestMangoHudLog returns the newest non-summary MangoHud CSV in dir whose
// mtime is at or after `since` (this run's launch). It excludes the *_summary.csv
// MangoHud writes alongside the per-frame log. No qualifying log is an error:
// it means MangoHud never armed (launch options unset) — which must fail the
// pass loudly, never silently produce no data.
func newestMangoHudLog(dir string, since time.Time) (string, error) {
	matches, err := filepath.Glob(filepath.Join(dir, "*.csv"))
	if err != nil {
		return "", err
	}
	var best string
	var bestMod time.Time
	for _, m := range matches {
		if strings.Contains(filepath.Base(m), "_summary") {
			continue
		}
		fi, err := os.Stat(m)
		if err != nil {
			continue
		}
		if fi.ModTime().Before(since) {
			continue
		}
		if best == "" || fi.ModTime().After(bestMod) {
			best, bestMod = m, fi.ModTime()
		}
	}
	if best == "" {
		return "", fmt.Errorf("no MangoHud log at/after this run's launch in %s — "+
			"is MangoHud armed in the game's Steam launch options (MANGOHUD=1 MANGOHUD_CONFIG=...autostart_log=1)?", dir)
	}
	return best, nil
}

// cloudGuardFor picks the Steam Cloud guard from the operator's affirmation.
// We do not flip cloud (Steam clobbers on-disk config while running); instead the
// operator affirms a safe state and the guard is a no-op, or — absent any
// affirmation — the guard aborts the run (ExecuteFixedRoute never installs the
// curated save when Disable errors).
func cloudGuardFor(curatedIsMine, steamOffline bool) gamerun.CloudGuard {
	switch {
	case curatedIsMine:
		return noopCloudGuard{reason: "curated save is the operator's own Steam account save; a cloud sync only re-uploads their own data"}
	case steamOffline:
		return noopCloudGuard{reason: "operator affirms Steam is in Offline Mode; no cloud sync occurs during the run"}
	default:
		return abortCloudGuard{}
	}
}

type noopCloudGuard struct{ reason string }

func (n noopCloudGuard) Disable() error {
	fmt.Printf("fixed_route: Steam Cloud guard is a no-op — %s\n", n.reason)
	return nil
}
func (noopCloudGuard) Enable() error { return nil }

type abortCloudGuard struct{}

func (abortCloudGuard) Disable() error {
	return errors.New("Steam Cloud is not affirmed safe: installing the benchmark save could sync over real saves. " +
		"Pass --curated-is-mine (the curated save is YOUR Steam account's) or put Steam in Offline Mode and pass --steam-offline")
}
func (abortCloudGuard) Enable() error { return nil }

// saveIsolationBroken returns the save-dir entry names that are NOT part of the
// curated set — i.e. files Steam Cloud re-synced back in after the swap. Empty
// means isolation held (only the curated save is present).
func saveIsolationBroken(liveNames, curatedNames []string) []string {
	curated := make(map[string]bool, len(curatedNames))
	for _, n := range curatedNames {
		curated[n] = true
	}
	var extra []string
	for _, n := range liveNames {
		if !curated[n] {
			extra = append(extra, n)
		}
	}
	return extra
}

func dirNames(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names, nil
}

// verifySaveIsolation errors if the live save dir holds anything beyond the
// curated set — the signature of Steam Cloud having re-synced the user's other
// saves in (which breaks curated-scene isolation and risks the on-exit upload).
// Steam Cloud cannot be disabled from outside the client, so this fails loud
// with the operator fix rather than benching the wrong scene.
func verifySaveIsolation(saveDir, curatedDir string) error {
	live, err := dirNames(saveDir)
	if err != nil {
		return fmt.Errorf("listing save dir %s: %w", saveDir, err)
	}
	curated, err := dirNames(curatedDir)
	if err != nil {
		return fmt.Errorf("listing curated dir %s: %w", curatedDir, err)
	}
	if extra := saveIsolationBroken(live, curated); len(extra) > 0 {
		return fmt.Errorf("Steam Cloud re-synced %d save(s) into the save dir (e.g. %q) — curated-scene "+
			"isolation broke, so the route would load the wrong save. Disable Steam Cloud for this game "+
			"(Steam → the game → Properties → General → uncheck \"Keep game saves in the Steam Cloud\"), or "+
			"bench with Steam in Offline Mode, then retry", len(extra), extra[0])
	}
	return nil
}

// fixedRoutePassImportOptions builds the importOptions for one fixed_route
// pass. Pulled out of the OnPass closure below as its own pure function so it
// is directly unit-testable: runFixedRouteGamerun's other hooks (Launch,
// Hold, ...) reach real Steam/gamescope/MangoHud, which makes driving the
// closure itself off real hardware unsafe in a test, but nothing about
// whether an operator's claims survive into the sealed manifest depends on
// any of that - it depends only on this literal.
func fixedRoutePassImportOptions(o fixedRouteCmdOpts, recipe gamerecipe.GameRecipe, rt route.Route, curatedDir, sliced string, settings map[string]string, pass int) importOptions {
	return importOptions{
		Format:        "mangohud",
		LogPath:       sliced,
		Workload:      recipe.ID,
		Settings:      settings,
		Scenario:      rt.Name,
		Pass:          pass,
		DeviceID:      o.devID,
		PlatformID:    o.platID,
		StorageSource: "internal",
		BuildID:       o.buildID,
		// Primed is deliberately LEFT UNSET (zero value: false), not hardcoded
		// true the way the menu-nav and standalone OnPass closures do. Primed
		// means "the in-game settings were confirmed applied before this
		// capture" (see --primed's own definition, cmd/rigbench/import.go),
		// NOT "the process was relaunched" - those are different claims. The
		// menu-nav path earns true by calling settings.Write before each
		// relaunch ("settings.Write + relaunch IS the preflight gate here",
		// its own comment at the Primed: true above runGamerun's OnPass); the
		// standalone path writes via settings.WriteKeyValue AND goes further,
		// verifying the game's own resolution readback and refusing to seal on
		// a mismatch (capture.ReportedResolution / SameResolution, inside
		// runStandaloneGamerun). ExecuteFixedRoute does neither: it never writes an
		// in-game setting and never reads one back to confirm --settings'
		// claim. Setting Primed true here would assert a preflight gate that
		// never ran, on top of settings_hash staying empty (nothing here read
		// a config file back - see bundle.Manifest.SettingsHash's own doc) -
		// self-contradictory evidence in one bundle. The findings log records
		// primed=false for fixed_route as an intentional "weaker evidence, by
		// design" choice, not an oversight; leave it alone. Because Primed
		// stays false, internal/score/aggregate.go's gate still invalidates a
		// fixed_route aggregate today even with --cache-warmed correctly
		// threaded (see cacheWarmed's doc on fixedRouteCmdOpts) - making a
		// fixed_route run scoreable is a separate, not-yet-built change (an
		// explicit --primed operator-claim flag, defaulting false, threaded
		// exactly like --cache-warmed), out of scope here.
		//
		// CacheWarmed MUST be threaded from o.cacheWarmed (the operator's
		// --cache-warmed flag), never left to its zero value or inferred. It is
		// a claim the operator makes, not a measurement this path can take:
		// nothing observable during a fixed_route pass proves the shader cache
		// was pre-warmed before this run. This field did not exist on
		// fixedRouteCmdOpts until the fix that added this comment; before it,
		// --cache-warmed was parsed by the gamerun flag set (gamerun_cmd.go)
		// and then silently dropped on this path alone (the menu-nav and
		// standalone OnPass closures forwarded it correctly) - every
		// fixed_route bundle sealed cache_warmed:false no matter what the
		// operator asserted, and internal/score/aggregate.go excluded the
		// aggregate from scoring with no signal that the claim was ever made,
		// let alone ignored.
		CacheWarmed: o.cacheWarmed,
		AmbientC:    o.ambientC,
		BundleRoot:  o.bundleRoot,
		StorePath:   o.store,
		Notes: fmt.Sprintf("gamerun(fixed_route): %s save=%s route=%s pass %d (capture_source=imported)",
			recipe.ID, filepath.Base(curatedDir), rt.Name, pass),
	}
}

// runFixedRouteGamerunFn indirects runGamerun's fixed_route dispatch through a
// package-level variable so a test can substitute a fake and observe the
// fixedRouteCmdOpts the dispatch actually built - in particular, that
// --cache-warmed reached the cacheWarmed field - without driving
// runFixedRouteGamerun itself, which reaches real Steam/gamescope/MangoHud
// and cannot be safely run off real hardware in a unit test. Production code
// never reassigns this; only tests do, restoring it afterward.
var runFixedRouteGamerunFn = runFixedRouteGamerun

// runFixedRouteGamerun wires ExecuteFixedRoute's device hooks and runs it.
func runFixedRouteGamerun(recipe gamerecipe.GameRecipe, plat gamerecipe.Platform, o fixedRouteCmdOpts) int {
	// Guarantee the terminal write on every exit path below, the same way the
	// menu-nav tail of runGamerun does: a local `err`, assigned (never
	// shadowed) at each early return, read by this defer at function-exit
	// time. o.status is nil-safe, so this is registered unconditionally.
	var err error
	defer func() {
		if err != nil {
			_ = o.status.Finish(false, err.Error())
		}
	}()

	if plat.SaveParent == "" || plat.CuratedSave == "" {
		err = fmt.Errorf("fixed_route recipe %q must declare save_parent + curated_save", recipe.ID)
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	routes, err := route.LoadDir(o.routeDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	rt, ok := routes[plat.Route]
	if !ok {
		err = fmt.Errorf("route %q (declared by %s) not found in %s", plat.Route, recipe.ID, o.routeDir)
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	prefixPath := o.prefix
	if prefixPath == "" {
		var home string
		home, err = os.UserHomeDir()
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench gamerun: --prefix not given and no $HOME:", err)
			return 1
		}
		prefixPath = filepath.Join(home, ".local", "share", "Steam", "steamapps", "compatdata", recipe.AppID, "pfx")
	}

	saveParent := gamerun.ExpandPath(plat.SaveParent, prefixPath, "")
	var saveDir string
	if plat.SaveDirDirect {
		// SaveParent IS the save dir to swap (no per-account subdir), e.g.
		// Starfield's .../Documents/My Games/Starfield/Saves.
		saveDir = saveParent
	} else {
		saveDir, err = resolveAccountSaveDir(saveParent)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
			return 1
		}
	}
	curatedDir := filepath.Join(o.recipeDir, plat.CuratedSave)
	fi, statErr := os.Stat(curatedDir)
	if statErr != nil || !fi.IsDir() {
		err = fmt.Errorf("curated save %s is not a directory: %w", curatedDir, statErr)
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	logDir := o.mangohudLogs
	if logDir == "" {
		home, _ := os.UserHomeDir()
		logDir = filepath.Join(home, "rigbench-work", "mangohud-logs")
	}

	settings, err := parseSettings(o.settings)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun: --settings:", err)
		return 1
	}

	appid, process := recipe.AppID, plat.ProcessName
	fmt.Printf("fixed_route: %s\n  save dir:    %s\n  curated:     %s\n  mangohud:    %s\n  route:       %s (%d pass)\n",
		recipe.ID, saveDir, curatedDir, logDir, rt.Name, o.passes)

	saves := saveswap.New(saveDir)
	cloud := cloudGuardFor(o.curatedIsMine, o.steamOffline)
	driver := newDeviceDriver(o.socketPath)

	opts := gamerun.FixedOptions{
		Passes:       o.passes,
		SkipSaveSwap: o.skipSwap,
		Status:       o.status,
		LoadWait:     90 * time.Second, // cold boot to main menu is slow
		Modals:       buildModalSignatures(plat.Modals, o.recipeDir),
		Checkpoints:  buildCheckpointSignatures(plat.Checkpoints, o.recipeDir),
		Launch: func() error {
			_ = stopGame(appid, process) // ensure a clean cold start (no lingering instance)
			return steam.Launch(appid)
		},
		Hold: func(d gamerun.Driver, c route.Capture) (time.Time, time.Time, error) {
			if c.Orbit {
				return time.Time{}, time.Time{}, errors.New("orbit capture needs a right-stick input token, which does not exist yet; author a stationary capture:<sec>")
			}
			start := time.Now()
			fmt.Printf("fixed_route: HOLD capture window %ds (stationary)\n", c.Seconds)
			time.Sleep(time.Duration(c.Seconds) * time.Second)
			return start, time.Now(), nil
		},
		FindLog: func(since time.Time) (string, error) {
			// 5s grace: MangoHud stamps the log a moment after game start.
			return newestMangoHudLog(logDir, since.Add(-5*time.Second))
		},
		Slice: func(raw string, s, e time.Time) (string, int, error) {
			out := strings.TrimSuffix(raw, ".csv") + "_benchmark.csv"
			n, err := gamerun.SliceMangoHudFile(raw, out, s, e, 2*time.Second)
			return out, n, err
		},
		OnPass: func(pass int, sliced string) error {
			sealed, mt, err := doImport(os.DirFS("/"), fixedRoutePassImportOptions(o, recipe, rt, curatedDir, sliced, settings, pass))
			if err != nil {
				return err
			}
			printImportSummary(sealed, mt)
			// Emitted HERE, not in ExecuteFixedRoute: this is the only scope
			// that holds both the sealed bundle and the status writer.
			emitBundleEvents(o.status, sealed)
			o.recorder.after(sealed)
			return nil
		},
		Quit: func() error {
			return stopGame(appid, process)
		},
		VerifyIsolation: func() error {
			return verifySaveIsolation(saveDir, curatedDir)
		},
	}

	plan := gamerun.FixedPlan{Game: recipe, Platform: plat, Route: rt, CuratedDir: curatedDir}
	sum, err := gamerun.ExecuteFixedRoute(plan, driver, saves, cloud, opts)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	// The executor loop itself completed without error; the verdict still comes
	// from sum.Failures (see finishFromSummary).
	finishFromSummary(o.status, sum)

	fmt.Printf("gamerun(fixed_route): %s — %d pass(es) imported\n", recipe.ID, sum.Passes)
	for _, f := range sum.Failures {
		fmt.Fprintln(os.Stderr, "  FAILURE:", f)
	}
	if len(sum.Failures) > 0 {
		return 1
	}
	return 0
}
