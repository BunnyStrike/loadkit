// This file backs `rigbench gamerun` (Task 7): the command-line entry point
// for the game-run executor loop (internal/gamerun.Execute). It resolves a
// game recipe + route set + ladder into a gamerun.Plan, builds the on-device
// Driver (input serve/cmd for gamepad input, gamescopectl for screenshots),
// and runs the loop, importing each pass's result IN-PROCESS via doImport
// (import.go) rather than shelling out to `rigbench import` - both live in
// package main, so the exported importOptions/doImport are called directly.
//
// CRITICAL, and the whole reason gamerecipe.PlatformFor takes goos + a
// separate device/platform pair: the recipe SECTION (linux/windows paths,
// route, quit_route) is selected by runtime.GOOS - the actual OS this
// process is running on - never by platform.Detect().OS, which is a DISTRO
// string ("SteamOS", "nobara", ...) that will never match a "linux"/
// "windows" map key. device.Detect/platform.Detect are used here only to
// ATTRIBUTE the imported bundles to a device/platform id (or accept an
// operator override via --device/--platform) - a completely separate
// concern from which recipe section runs.
package main

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/capture"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/limiters"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/screendetect"
	"github.com/bunnystrike/rigbench/internal/steam"
)

// gamerunSessionGate evaluates whether a recipe may run in the live session.
// It is pure (no I/O) so it is unit-testable. header is always printed (it
// states the resolved mode); problem is a non-empty line when there is a
// mismatch (abort=true) or an unverifiable session (abort=false, a warning).
func gamerunSessionGate(game, liveSession, required string) (header, problem string, abort bool) {
	req := required
	if req == "" {
		req = "any"
	}
	header = fmt.Sprintf("gamerun: session=%s (required: %s)", liveSession, req)
	verdict, reason := platform.SessionSatisfies(liveSession, required)
	switch verdict {
	case platform.SessionMismatch:
		problem = fmt.Sprintf("gamerun: %s requires a %s session, but %s. Switch the Steam Machine's session mode and retry.", game, req, reason)
		abort = true
	case platform.SessionUnverifiable:
		problem = fmt.Sprintf("gamerun: WARNING - %s wants a %s session but %s; proceeding. If it crashes, verify the box's session mode.", game, req, reason)
	}
	return header, problem, abort
}

// buildLauncherSignature converts a recipe's launcher detect block into the
// screendetect signature the executor uses to gate the launcher clear,
// resolving Reference relative to the recipe dir. Returns nil when the launcher
// declares no detect block (the executor then falls back to a timed clear).
func buildLauncherSignature(l gamerecipe.Launcher, recipeDir string) *screendetect.Signature {
	if l.Detect == nil {
		return nil
	}
	return &screendetect.Signature{
		Name:      "launcher",
		Reference: filepath.Join(recipeDir, l.Detect.Reference),
		Region:    l.Detect.Region,
		Threshold: l.Detect.Threshold,
		Dismiss:   l.Clear,
	}
}

// buildModalSignatures converts a platform's recipe modals into the runner's
// signature map, resolving each Reference relative to the recipe directory so
// the committed asset is found regardless of the process working directory.
func buildModalSignatures(modals []gamerecipe.Modal, recipeDir string) map[string]screendetect.Signature {
	out := make(map[string]screendetect.Signature, len(modals))
	for _, m := range modals {
		out[m.Name] = screendetect.Signature{
			Name:        m.Name,
			Reference:   filepath.Join(recipeDir, m.Reference),
			Region:      m.Region,
			Threshold:   m.Threshold,
			Dismiss:     m.Dismiss,
			NormalizeTo: m.NormalizeTo,
		}
	}
	return out
}

// buildCheckpointSignatures resolves recipe checkpoint data into the signature
// map the runner's expect: steps look up. Reference paths resolve against the
// recipe dir, exactly as modal references do.
func buildCheckpointSignatures(cps []gamerecipe.Checkpoint, recipeDir string) map[string]screendetect.Signature {
	out := map[string]screendetect.Signature{}
	for _, c := range cps {
		out[c.Name] = screendetect.Signature{
			Name:        c.Name,
			Reference:   filepath.Join(recipeDir, c.Reference),
			Region:      c.Region,
			Threshold:   c.Threshold,
			Aspect:      c.Aspect,
			NormalizeTo: c.NormalizeTo,
		}
	}
	return out
}

func runGamerun(args []string) int {
	fs := flag.NewFlagSet("gamerun", flag.ContinueOnError)
	game := fs.String("game", "", "game recipe id, e.g. cyberpunk2077 (required)")
	ladderPath := fs.String("ladder", "", "ladder file, e.g. plans/cyberpunk-ladder.yaml (required)")
	prefix := fs.String("prefix", "", "Proton prefix path (default: this game's Steam compatdata pfx under $HOME - "+
		"native games ignore {prefix} entirely, so this only matters on Proton titles)")
	bundleRoot := fs.String("bundles", "bundles", "where to write sealed bundles")
	storePath := fs.String("store", "index.sqlite", "sqlite index path")
	exeName := fs.String("exe", "Cyberpunk2077.exe", "process substring used to detect the game is running/gone")
	deviceID := fs.String("device", "", "device id to attribute imports to (default: detect this machine)")
	platformID := fs.String("platform", "", "platform id to attribute imports to (default: detect this machine)")
	recipeDir := fs.String("recipes", "recipes/games", "game recipe directory")
	routeDir := fs.String("routes", "routes", "route directory")
	socketPath := fs.String("socket", defaultSocketPath, "unix domain socket of a running 'rigbench input serve' "+
		"(the executor drives the game through it - start 'rigbench input serve' first)")
	benchTimeout := fs.Duration("bench-timeout", 0, "max wait for the game's own result file after launch (0 = the path's default; standalone defaults to 20m). Raise it for a slow benchmark, a cold shader cache or a high resolution")
	statusFile := fs.String("status-file", "", "write run progress and terminal state as JSON to this path "+
		"(temp+rename; readers must poll, never tail)")
	steamapps := fs.String("steamapps", "", "Steam library steamapps dir for standalone games "+
		"(default: $HOME/.local/share/Steam/steamapps)")
	// fixed_route flags (ignored by the other kinds).
	buildID := fs.String("build-id", "", "steam build id (appmanifest \"buildid\") stamped as steam_build_id for provenance. REQUIRED for a couchrig row to be approved on formats that don't self-report a build (alien-isolation, source-timedemo, mangohud); --format cyberpunk reads its own and that wins.")
	cacheWarmed := fs.Bool("cache-warmed", false, "affirm the shader cache was already populated before these passes (e.g. by a discarded warm-up run). Defaults FALSE, which marks the aggregate invalid - a cold-cache run under-reports. Only pass this when a warm-up actually happened; it is a claim, not a measurement.")
	uncap := fs.Bool("uncap", false, "lift the recipe's frame limiters (game vsync from limiters.game_settings, and DXVK's present interval for proton games) for this run, and put them back afterwards")
	settingsRaw := fs.String("settings", "", "graphics settings claim for fixed_route bundles, e.g. \"preset=high,resolution=1440p,upscaling=fsr-quality\"")
	mangohudLogs := fs.String("mangohud-logs", "", "dir MangoHud writes logs to for fixed_route (default $HOME/rigbench-work/mangohud-logs)")
	curatedIsMine := fs.Bool("curated-is-mine", false, "fixed_route cloud guard: affirm the curated save is YOUR Steam account's (a sync only re-uploads your own data)")
	steamOffline := fs.Bool("steam-offline", false, "fixed_route cloud guard: affirm Steam is in Offline Mode (no cloud sync occurs)")
	passesOverride := fs.Int("passes", 0, "number of measured passes for this run (0 = the recipe's default); applies to every recipe kind")
	recordsRoot := fs.String("records", "", "also write a canonical run record per sealed pass under this root (<records>/<date>/<device_id>/<run_id>.json); empty = none")
	ambientRaw := fs.String("ambient-c", "", "ambient room temperature in C for this session; sealed into every pass's manifest (and record)")
	sysroot := fs.String("sysroot", "/", "filesystem root for the record's device/OS detection")
	registryPath := fs.String("registry", "", "device registry for the record's device label (default ~/.rigbench/devices.json)")
	noSwap := fs.Bool("no-swap", false, "fixed_route ADDITIVE mode: do NOT swap the save dir (no backup/install/restore). "+
		"For cloud-heavy games — the benchmark scene must already be the NEWEST save (inject it additively as a new slot); "+
		"CONTINUE loads it. Nothing is removed, so cloud can stay on and no saves are lost.")
	fs.Usage = func() {
		fmt.Fprint(os.Stderr, `usage: rigbench gamerun --game <id> --ladder <path> [flags]

Ties the executor loop together for one game and one settings ladder: for
each rung, write settings, launch the game (relaunch between passes), drive
the benchmark route Passes times, collect + import each pass's result, then
move to the next rung. Requires 'rigbench input serve' already running (see
'rigbench input serve --help') - the executor drives it via 'input cmd'.

flags:
`)
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}

	// The status file is opened HERE - immediately after flag parsing, before
	// the first refusal below - and not later, once the recipe and platform
	// have resolved. Two separate reasons, both learned the hard way:
	//
	//  1. EVERY refusal is a terminal outcome a detached client must see. The
	//     Loadkit client deliberately does not watch this process (a GUI on the
	//     device under test perturbs the very frame budget being measured), so
	//     for it the exit code does not exist - the file is the only signal, and
	//     "no file" is indistinguishable from "still running". A writer built
	//     after the refusals cannot report them at all, which is exactly the
	//     ambiguity 26b9c9e fixed for the route-not-found path and this
	//     construction point fixes for the other seven (missing --game, recipe
	//     not found, no platform section for this GOOS, missing/unloadable
	//     --ladder, ladder/game mismatch, device-id failure, platform-id
	//     failure, and the session-mode gate - the likeliest operator error of
	//     the lot).
	//
	//  2. An unwritable --status-file must fail LOUDLY ONCE rather than silently
	//     forever. Every Emit/Finish ignores its error by design (a benchmark
	//     that dies because it could not write a progress file is strictly worse
	//     than one that runs unobserved - see StatusWriter's doc), so a path
	//     pointing into a directory that does not exist would otherwise fail on
	//     every single write with nothing said. The eager first write below
	//     surfaces that immediately, as a warning; it never aborts the run.
	//
	// The run id names this INVOCATION, not a bundle: one gamerun can seal many
	// bundles (a ladder x its passes), so no single bundle run id could stand in
	// for it. Per-bundle correlation is carried by the pass_imported /
	// bundle_sealed events instead, which emit the sealed bundle's own run id
	// and bundle hash (see emitBundleEvents).
	var ambientC *float64
	if strings.TrimSpace(*ambientRaw) != "" {
		v, perr := strconv.ParseFloat(strings.TrimSpace(*ambientRaw), 64)
		if perr != nil {
			fmt.Fprintf(os.Stderr, "rigbench gamerun: --ambient-c %q is not a number\n", *ambientRaw)
			return 2
		}
		ambientC = &v
	}

	gameID := strings.TrimSpace(*game)
	runIDGame := gameID
	if runIDGame == "" {
		runIDGame = "unknown-game"
	}
	runID := fmt.Sprintf("%s-%d", runIDGame, time.Now().Unix())
	// err is declared here, at function scope, because the deferred Finish below
	// reads THIS variable at defer time: every early return in this function
	// must assign to it (never shadow it with `:=`) for its refusal to reach the
	// status file.
	var err error
	var sw *gamerun.StatusWriter
	if *statusFile != "" {
		sw = gamerun.NewStatusWriter(*statusFile, runID)
		if werr := sw.Emit("started", runIDGame); werr != nil {
			fmt.Fprintf(os.Stderr, "rigbench gamerun: WARNING - cannot write --status-file %s: %v\n"+
				"  this run will proceed UNOBSERVED (a status-file problem never aborts a benchmark);\n"+
				"  this warning is printed once, further write failures are silent.\n", *statusFile, werr)
		}
		// Fires for every return in THIS function, including the dispatches
		// below - which is why each dispatch hands ownership over and disarms
		// this defer first (see runStandaloneGamerun/runFixedRouteGamerun).
		defer func() {
			if err != nil {
				_ = sw.Finish(false, err.Error())
			}
		}()
	}

	// A previous run that died before restoring (power loss, SIGKILL) left its limiter
	// overrides in place. Resolve them before anything else; refuse to stack a run on top of
	// overrides that can't be put back.
	if rerr := restoreLimiters(limiters.JournalPath(*storePath), sw); rerr != nil {
		err = rerr
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	if gameID == "" {
		err = errors.New("--game is required")
		fmt.Fprintln(os.Stderr, "rigbench gamerun: --game is required")
		return 2
	}

	recipes, err := gamerecipe.Load(*recipeDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	recorder := passRecorder{}
	if *recordsRoot != "" {
		recorder = passRecorder{enabled: true, bundleRoot: *bundleRoot, opts: recordEmitOptions{
			recordsRoot: *recordsRoot, prov: detectProvenance(*sysroot, *registryPath), recipes: recipes,
			steamapps: *steamapps, goos: goosForRecords(), ambientC: ambientC,
		}}
	}
	recipe, ok := recipes[*game]
	if !ok {
		err = fmt.Errorf("game %q not found in %s", *game, *recipeDir)
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	// goos MUST be runtime.GOOS, not a detected distro string - see the
	// package doc comment above and gamerecipe.PlatformFor's own doc.
	// --passes used to be honoured only by the fixed_route path and silently
	// discarded for the other two kinds (an open item in the session log). The recipe
	// is a value copy here, so overriding its Passes reaches every executor.
	if *passesOverride > 0 {
		recipe.Passes = *passesOverride
	}
	plat, ok := recipe.PlatformFor(runtime.GOOS, "")
	if !ok {
		err = fmt.Errorf("%s has no platform section for %s - not runnable here", *game, runtime.GOOS)
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	// --uncap is applied only on the standalone path (liftLimiters writes the trigger-file
	// overrides and dxvk.conf there). Say so rather than silently measuring a capped run.
	if *uncap && !recipe.IsStandalone() {
		fmt.Fprintln(os.Stderr, "rigbench gamerun: --uncap is only supported for standalone_benchmark recipes; running with limiters in place")
	}

	// The ladder is a settings sweep the menu-nav + standalone paths run; the
	// fixed_route path takes settings as a claim (--settings), not a written
	// file, so it needs no ladder.
	var ladder gamerun.Ladder
	if !recipe.IsFixedRoute() {
		if strings.TrimSpace(*ladderPath) == "" {
			err = errors.New("--ladder is required")
			fmt.Fprintln(os.Stderr, "rigbench gamerun: --ladder is required")
			return 2
		}
		ladder, err = gamerun.LoadLadder(*ladderPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
			return 1
		}
		if ladder.Game != recipe.ID {
			err = fmt.Errorf("ladder %s is for game %q, but --game is %q", *ladderPath, ladder.Game, recipe.ID)
			fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
			return 2
		}
	}

	// Resolve device/platform attribution ONCE, up front, so a machine
	// rigbench cannot identify (e.g. --device/--platform both needed but
	// neither given) fails before the ladder runs rather than after the
	// first pass's benchmark - reuses the exact same detect-or-override
	// helpers `rigbench import` uses (resolveDeviceID/resolvePlatformID in
	// import.go), so gamerun's attribution logic never drifts from import's.
	root := os.DirFS("/")
	devID, err := resolveDeviceID(root, *deviceID)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	platID, err := resolvePlatformID(root, *platformID)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	// Session-mode gate: refuse a wrong-mode run up front (e.g. a desktop-only
	// benchmark under gamescope) rather than launching into a crash. Checks the
	// LIVE session regardless of any --platform override, since the override
	// does not change what the box is actually running.
	if info, derr := platform.Detect(root); derr == nil {
		header, problem, abort := gamerunSessionGate(recipe.ID, info.Session, recipe.RequiresSession)
		fmt.Println(header)
		if problem != "" {
			fmt.Fprintln(os.Stderr, problem)
		}
		if abort {
			// Assign the shared err so the deferred Finish stamps a terminal
			// failure. Of every refusal in this function this is the one most
			// likely to be hit in the field (running a desktop-only benchmark
			// under gamescope, or vice versa), and it is the one a detached
			// client most needs to be told about: it sees no stderr, so without
			// this the run simply looks like it never ended.
			err = errors.New(problem)
			return 1
		}
	} else {
		fmt.Fprintf(os.Stderr, "gamerun: could not detect session mode (%v); skipping session gate\n", derr)
	}

	// The standalone-benchmark path (Kind == KindStandalone) has no
	// navigation: no route, no Driver, no 'input serve' socket requirement.
	// Dispatch BEFORE the menu-nav path loads routes/builds a Driver below,
	// so a standalone recipe never needs a route file or a running socket.
	if recipe.IsStandalone() {
		return runStandaloneGamerun(recipe, plat, ladder, *steamapps, devID, platID, *bundleRoot, *storePath, handOffStatus(&sw), *benchTimeout, *buildID, *cacheWarmed, ambientC, recorder, *uncap)
	}

	// The fixed_route path (Kind == KindFixedRoute) benches a game with no
	// built-in benchmark over a curated save + MangoHud. It has its own hooks
	// (save-swap, cloud guard, capture window) and does not use the ladder
	// (settings are a claim, not a written file), so dispatch here before the
	// menu-nav path builds its Driver + result-file plumbing.
	if recipe.IsFixedRoute() {
		passes := recipe.Passes
		if *passesOverride > 0 {
			passes = *passesOverride
		}
		return runFixedRouteGamerunFn(recipe, plat, fixedRouteCmdOpts{
			recipeDir: *recipeDir, routeDir: *routeDir, prefix: *prefix,
			devID: devID, platID: platID, bundleRoot: *bundleRoot, store: *storePath,
			socketPath: *socketPath, mangohudLogs: *mangohudLogs,
			buildID: *buildID, settings: *settingsRaw, passes: passes,
			curatedIsMine: *curatedIsMine, steamOffline: *steamOffline, skipSwap: *noSwap,
			// cacheWarmed forwards the operator's --cache-warmed claim the same
			// way the menu-nav (line ~381) and standalone (line ~597) dispatches
			// below do; see fixedRoutePassImportOptions in fixedroute_cmd.go for
			// why this must be threaded rather than inferred on this path.
			cacheWarmed: *cacheWarmed,
			ambientC:    ambientC,
			recorder:    recorder,
			status:      handOffStatus(&sw),
		})
	}

	routes, err := route.LoadDir(*routeDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	if _, ok := routes[plat.Route]; !ok {
		err = fmt.Errorf("route %q (declared by %s's %s platform) not found in %s", plat.Route, *game, runtime.GOOS, *routeDir)
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}

	prefixPath := *prefix
	if prefixPath == "" {
		var home string
		home, err = os.UserHomeDir()
		if err != nil {
			fmt.Fprintln(os.Stderr, "rigbench gamerun: --prefix not given and could not determine $HOME:", err)
			return 1
		}
		// Standard Steam/Proton layout: ~/.local/share/Steam/steamapps/compatdata/<appid>/pfx.
		prefixPath = filepath.Join(home, ".local", "share", "Steam", "steamapps", "compatdata", recipe.AppID, "pfx")
	}

	d := newDeviceDriver(*socketPath)

	onPass := func(rungIdx, passNum int, framesCSV, summaryJSON string) error {
		sealed, mt, err := doImport(os.DirFS("/"), importOptions{
			Format:      "cyberpunk",
			LogPath:     framesCSV,
			SummaryPath: summaryJSON,
			Workload:    recipe.ID,
			// Settings is left unset deliberately: --format cyberpunk with a
			// summary present reads settings back from the game's own report,
			// which outranks any claim this command could type (doImport).
			Scenario:      plat.Route,
			Pass:          passNum,
			DeviceID:      devID,
			PlatformID:    platID,
			StorageSource: "internal",
			Primed:        true, // settings.Write + relaunch IS the preflight gate here
			CacheWarmed:   *cacheWarmed,
			BundleRoot:    *bundleRoot,
			StorePath:     *storePath,
			AmbientC:      ambientC,
			Notes: fmt.Sprintf("gamerun: %s ladder %s rung %d/%d %v pass %d",
				recipe.ID, ladder.Game, rungIdx, len(ladder.Rungs)-1, ladder.Rungs[rungIdx], passNum),
		})
		if err != nil {
			return err
		}
		printImportSummary(sealed, mt)
		// Emitted HERE, not in the executor: this is the only scope that holds
		// both the sealed bundle and the status writer.
		emitBundleEvents(sw, sealed)
		return nil
	}

	p := gamerun.Plan{
		Game:     recipe,
		Platform: plat,
		Ladder:   ladder,
		Routes:   routes,
		Prefix:   prefixPath,
	}
	sum, err := gamerun.Execute(p, d, gamerun.ExecOptions{
		ExeName:           *exeName,
		Modals:            buildModalSignatures(plat.Modals, *recipeDir),
		Checkpoints:       buildCheckpointSignatures(plat.Checkpoints, *recipeDir),
		LauncherSignature: buildLauncherSignature(recipe.Launcher, *recipeDir),
		LauncherProcess:   recipe.Launcher.Process,
		OnPass:            onPass,
		Status:            sw,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	// The executor loop itself completed without error; sw is nil-safe. The
	// VERDICT still comes from sum.Failures - see finishFromSummary.
	finishFromSummary(sw, sum)

	fmt.Printf("gamerun: %s - %d rung(s) attempted, %d pass(es) imported\n", recipe.ID, sum.Rungs, sum.Passes)
	for _, f := range sum.Failures {
		fmt.Fprintln(os.Stderr, "  FAILURE:", f)
	}
	if len(sum.Failures) > 0 {
		return 1
	}
	return 0
}

// handOffStatus transfers ownership of the status writer to a sub-dispatch:
// it returns the current writer and nils out the caller's variable, which
// DISARMS the caller's deferred Finish (a nil *StatusWriter is a no-op
// receiver by contract - see status.go).
//
// This exists to remove a landmine, not to add a feature. runGamerun's defer
// closes over its function-scope `err` and is registered BEFORE the
// standalone/fixed_route dispatches, each of which writes its own terminal
// state through its own defer. That was correct only by accident: `err` simply
// happens to be nil at the dispatch lines today, so the outer defer does
// nothing. Any future tolerated-error assignment between the writer's
// construction and a dispatch would silently stamp `failed` over the
// sub-function's own Finish(true, ...) - a status file claiming a successful
// run had failed, or vice versa, decided by ordering rather than by fact.
// Handing the writer over makes "the callee owns the terminal write from here"
// explicit and unconditional.
func handOffStatus(sw **gamerun.StatusWriter) *gamerun.StatusWriter {
	owned := *sw
	*sw = nil
	return owned
}

// finishFromSummary writes the run's terminal verdict from what the run
// actually produced. The verdict is len(sum.Failures) == 0, NOT "the executor
// loop returned without error", and the distinction is the whole point: the
// loop records a failed pass and keeps going, so a run in which every single
// pass failed - and which therefore produced zero bundles - still returns a nil
// error. Reporting that as ok:true told the Loadkit client, which never sees
// the exit code (it suspends its own renderer during capture and reads only
// this file), that a benchmark producing no numbers had succeeded.
//
// The failures are joined into Error so the file says WHICH passes failed
// rather than merely that something did; a detached client has no other source
// for that, since the per-failure lines go to stderr.
func finishFromSummary(sw *gamerun.StatusWriter, sum gamerun.Summary) {
	_ = sw.Finish(len(sum.Failures) == 0, strings.Join(sum.Failures, "; "))
}

// terminateCleanup is the signal-path cleanup for an uncapped run: it puts the limiters back
// BEFORE stopping the game. DXVK reads dxvk.conf only at game start, so the order costs nothing,
// while StopGame can block for 30s+ and a service manager's SIGKILL escalation would otherwise
// skip the restore entirely.
func terminateCleanup(restoreLim, stopGame func()) func() {
	return func() {
		restoreLim()
		stopGame()
	}
}

// finishStandalone restores the limiters (idempotent) and then writes the terminal verdict, so
// the restore events are in the file before a reader sees it go terminal.
func finishStandalone(sw *gamerun.StatusWriter, sum gamerun.Summary, restoreLim func()) {
	restoreLim()
	finishFromSummary(sw, sum)
}

// emitBundleEvents records one imported+sealed pass, carrying the sealed
// bundle's own identity rather than a description of where the loop was.
//
// The two events are kept distinct instead of collapsed because they answer
// two different questions, and each answer is a different identifier of the
// same artifact:
//
//   - pass_imported carries the bundle's RunID
//     (import-<device>-<platform>-<workload>-p<N>-<hash12>), which is the key
//     the bundle directory and the sqlite index row are named by. It is what a
//     client uses to FIND this pass's evidence on disk.
//   - bundle_sealed carries the BundleHash, the sha256 of the sealed manifest.
//     It is what a client uses to VERIFY that evidence is the same bytes this
//     run sealed.
//
// The project rule is "no number without a bundle hash". A status file whose
// only per-pass detail was the string "rung 0 pass 1" could not honour it: it
// correlated with nothing on disk, and neither did the status file's own run id
// (which names the invocation, not any one of the several bundles a ladder
// seals). These two events are what make the file's numbers checkable.
func emitBundleEvents(sw *gamerun.StatusWriter, sealed bundle.Manifest) {
	sw.Emit("pass_imported", sealed.RunID)
	sw.Emit("bundle_sealed", sealed.BundleHash)
}

// expectedBuildWarning compares the build a result self-reports against the
// recipe's expected_build (RIGB-7 pattern: WARN and record, never fail - a
// mismatched build is still an honest measurement of that build). "" when the
// recipe declares none, the format self-reports none, or they agree.
func expectedBuildWarning(recipe gamerecipe.GameRecipe, raw []byte) string {
	if recipe.ExpectedBuild == "" {
		return ""
	}
	got, ok := capture.ReportedBuild(recipe.ResultFormat, raw)
	if !ok || got == recipe.ExpectedBuild {
		return ""
	}
	return fmt.Sprintf("build mismatch: recipe %s expects build %s, the result reports %s", recipe.ID, recipe.ExpectedBuild, got)
}

// runStandaloneGamerun ties the standalone-benchmark loop to the import
// pipeline. Its OnPass imports the game's own result file via doImport with the
// recipe's result_format (e.g. "alien-isolation").
//
// Of the three recipe kinds this file dispatches, standalone_benchmark is the
// one the Loadkit Layer-1 spec designates as shippable to end users, so sw
// (constructed once, in runGamerun, for whichever recipe kind is actually
// dispatched) is not optional plumbing here - this is the contract's primary
// consumer.
func runStandaloneGamerun(recipe gamerecipe.GameRecipe, plat gamerecipe.Platform, ladder gamerun.Ladder,
	steamapps, devID, platID, bundleRoot, storePath string, sw *gamerun.StatusWriter,
	benchTimeout time.Duration, buildID string, cacheWarmed bool, ambientC *float64, recorder passRecorder, uncap bool) int {
	// Guarantee the terminal write on every exit path below, the same way the
	// menu-nav tail of runGamerun does: a local `err`, assigned (never
	// shadowed) at each early return, read by this defer at function-exit
	// time. sw is nil-safe, so this is registered unconditionally.
	var err error

	defer func() {
		if err != nil {
			_ = sw.Finish(false, err.Error())
		}
	}()

	// The completion gate (steam.WaitGone) depends on knowing the game's real
	// OS process name; --exe defaults to "Cyberpunk2077.exe" (a menu-nav-path
	// default), which would never match a standalone game's process, making
	// WaitGone return immediately as if the game had already exited. The
	// recipe's own process_name is required here - see gamerecipe.Platform.
	if plat.ProcessName == "" {
		err = fmt.Errorf("standalone recipe %q must declare platform process_name", recipe.ID)
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	var home string
	home, err = os.UserHomeDir()
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	if steamapps == "" {
		steamapps = filepath.Join(home, ".local", "share", "Steam", "steamapps")
	}
	installDir := gamerun.ExpandHome(strings.ReplaceAll(plat.InstallDir, "{steamapps}", steamapps), home)
	// exec_path set = a native binary run as a direct child, not through Steam
	// (superbench). Empty keeps the Steam path exactly as before.
	execPath := gamerun.ExpandHome(plat.ExecPath, home)

	var lifted liftedLimiters
	restoreLim := func() {}
	if uncap {
		var lerr error
		lifted, restoreLim, lerr = liftLimiters(recipe, plat, installDir, storePath, fmt.Sprintf("%s-%d", recipe.ID, time.Now().Unix()), sw)
		if lerr != nil {
			err = lerr
			fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
			return 1
		}
	}
	defer restoreLim()

	// Defers do NOT run when the process is signalled, so the defer below is
	// skipped entirely on a `systemctl stop` or a Ctrl-C. Without this handler
	// a signalled run leaves the status file non-terminal AND the game process
	// orphaned - both observed on hardware 2026-08-03, where the orphan then
	// made every later run a no-op relaunch against a game already running.
	// Registered here, after lifted/restoreLim exist, so a signal during the
	// run also puts the limiters back.
	stopSignals := gamerun.OnTerminate(sw, terminateCleanup(restoreLim, func() {
		_ = steam.StopGame(recipe.AppID, plat.ProcessName)
	}))
	defer stopSignals()

	onPass := func(rungIdx, passNum int, resultFile string) error {
		// Settings records the rung this pass ran under (converted from
		// settings.Rung's map[string]interface{} to the map[string]string
		// doImport/bundle.Manifest expect) so the sealed bundle honestly
		// reflects what WriteKeyValue already wrote for this rung, instead of
		// shipping with blank settings.
		rung := ladder.Rungs[rungIdx]
		settingsClaim := make(map[string]string, len(rung))
		for k, v := range rung {
			settingsClaim[k] = fmt.Sprint(v)
		}
		if lifted.GameLevel {
			settingsClaim["vsync"] = "off"
		}

		raw, readErr := os.ReadFile(resultFile)
		if readErr != nil {
			return fmt.Errorf("reading %s to verify what it ran: %w", resultFile, readErr)
		}
		// settingsClaim is what we ASKED for. Games that write their own result
		// file also record what they ACTUALLY ran at, and the two can differ
		// silently: asked 2560x1440, the display had no such mode, Alien fell back
		// to 3840x2160 and said so in its own readback. Sealing that bundle would
		// publish a 4K measurement labelled 1440p. Check before importing, and fail
		// the pass rather than record a resolution the run did not use.
		if want := strings.TrimSpace(settingsClaim["resolution"]); want != "" {
			if got, selfReports := capture.ReportedResolution(recipe.ResultFormat, raw); selfReports {
				if !capture.SameResolution(want, got) {
					return fmt.Errorf(
						"%s pass %d ran at %s but the rung asked for %s - the game's own result file disagrees with the settings we wrote. "+
							"Refusing to seal a bundle labelled %s. Usual cause: the display has no mode for the requested resolution, so the game silently fell back "+
							"(check `xrandr`; add one with `cvt`/`xrandr --newmode`/`--addmode`)",
						recipe.ID, passNum, got, want, want,
					)
				}
				fmt.Printf("gamerun: verified %s pass %d ran at %s (game's own readback)\n", recipe.ID, passNum, got)
			}
		}
		notes := fmt.Sprintf("gamerun(standalone): %s ladder rung %d/%d %v pass %d",
			recipe.ID, rungIdx, len(ladder.Rungs)-1, rung, passNum)
		if w := expectedBuildWarning(recipe, raw); w != "" {
			fmt.Fprintln(os.Stderr, "gamerun: WARNING:", w)
			notes += "; " + w
		}
		sealed, mt, err := doImport(os.DirFS("/"), importOptions{
			Format:   recipe.ResultFormat, // e.g. "alien-isolation"
			LogPath:  resultFile,
			Workload: recipe.ID,
			Settings: settingsClaim,
			// alien-isolation/source-timedemo self-report no build id, so without
			// this the row's gameBuildId is empty and couchrig can never approve it.
			BuildID:        buildID,
			Scenario:       "benchmark",
			AmbientC:       ambientC,
			Pass:           passNum,
			DeviceID:       devID,
			PlatformID:     platID,
			StorageSource:  "internal",
			Primed:         true,
			CacheWarmed:    cacheWarmed,
			LimitersLifted: lifted.Labels,
			BundleRoot:     bundleRoot,
			StorePath:      storePath,
			Notes:          notes,
		})
		if err != nil {
			return err
		}
		printImportSummary(sealed, mt)
		// Emitted HERE, not in the executor: this is the only scope that holds
		// both the sealed bundle and the status writer.
		emitBundleEvents(sw, sealed)
		return nil
	}

	sum, err := gamerun.ExecuteStandalone(gamerun.StandalonePlan{
		Game: recipe, Platform: plat, Ladder: ladder, InstallDir: installDir, ExecPath: execPath,
		TriggerOverrides: lifted.TriggerOverrides,
	}, gamerun.StandaloneOptions{
		ExeName: plat.ProcessName, OnPass: onPass, Status: sw,
		BenchTimeout: benchTimeout,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench gamerun:", err)
		return 1
	}
	// The executor loop itself completed without error; the verdict still comes
	// from sum.Failures (see finishFromSummary). The limiters go back first so their
	// events land before the terminal write; the defer above stays as a backstop.
	finishStandalone(sw, sum, restoreLim)

	fmt.Printf("gamerun(standalone): %s - %d rung(s), %d pass(es) imported\n", recipe.ID, sum.Rungs, sum.Passes)
	for _, f := range sum.Failures {
		fmt.Fprintln(os.Stderr, "  FAILURE:", f)
	}
	if len(sum.Failures) > 0 {
		return 1
	}
	return 0
}

// deviceDriver is the on-device gamerun.Driver: Send drives the persistent
// 'rigbench input serve' via 'input cmd' (see input_cmd.go - this process
// deliberately does not open its own uinput device, for the same
// CONTROLLER DISCONNECTED reason input_serve.go's package doc explains: a
// route needs ONE virtual pad held open start-to-finish, not one opened and
// torn down per step). Capture takes a real screenshot via gamescopectl (see
// its own doc below - "" is reserved for drivers with no screenshot backend,
// which deviceDriver never is): dismiss: guards SKIP when Capture() returns ""
// (a missed guard merely costs a retry), but expect: checkpoints hard-error
// instead of degrading to a skip - a route that declares checkpoints can
// never run unverified. Shoot is best-effort evidence only, via gamescopectl.
type deviceDriver struct {
	bin        string // path to this same rigbench binary
	socketPath string
	shotDir    string
}

func newDeviceDriver(socketPath string) *deviceDriver {
	bin, err := os.Executable()
	if err != nil {
		bin = "rigbench" // fall back to PATH lookup
	}
	return &deviceDriver{bin: bin, socketPath: socketPath, shotDir: "gamerun-shots"}
}

func (d *deviceDriver) Send(step string) error {
	cmd := exec.Command(d.bin, "input", "cmd", "--socket", d.socketPath, step)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("input cmd %s: %w (%s)", step, err, strings.TrimSpace(string(out)))
	}
	reply := strings.TrimSpace(string(out))
	if strings.HasPrefix(reply, "error:") {
		return fmt.Errorf("input cmd %s: %s", step, reply)
	}
	return nil
}

// Capture takes a screenshot to a temp PNG and returns its path, for modal
// detection. Same gamescopectl mechanism as Shoot, but the path is returned
// (not discarded) so RunRoute's dismiss guard can read it back. On failure it
// returns an error, which fails the dismiss guard loudly — we won't press
// into a screen we couldn't see. "" is reserved for drivers with no
// screenshot backend at all, which deviceDriver never is.
func (d *deviceDriver) Capture() (string, error) {
	if err := os.MkdirAll(d.shotDir, 0o755); err != nil {
		return "", err
	}
	// The launcher clear + dismiss guards capture frequently; a full-res PNG is
	// ~10 MB, so remove prior capture files before taking a new one to keep the
	// disk from filling (a full disk crashes Postgres fleet-wide - see docs).
	if olds, _ := filepath.Glob(filepath.Join(d.shotDir, "capture-*.png")); olds != nil {
		for _, f := range olds {
			_ = os.Remove(f)
		}
	}
	abs, err := filepath.Abs(filepath.Join(d.shotDir, fmt.Sprintf("capture-%d.png", time.Now().UnixMilli())))
	if err != nil {
		return "", err
	}
	cmd := exec.Command("gamescopectl", "screenshot", abs)
	cmd.Env = append(os.Environ(), "XDG_RUNTIME_DIR=/run/user/1000")
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("gamescopectl screenshot %s: %w (%s)", abs, err, strings.TrimSpace(string(out)))
	}
	// gamescopectl returns exit 0 BEFORE the compositor has written the PNG to
	// disk (measured ~2-3s async on this hardware). Handing the path back
	// immediately makes screendetect.Match open a file that does not exist yet
	// (or is half-written), failing every dismiss guard. Wait for the file to
	// appear and stop growing before returning.
	if err := waitForCompleteFile(abs, 10*time.Second); err != nil {
		return "", fmt.Errorf("gamescopectl screenshot %s: %w", abs, err)
	}
	return abs, nil
}

// waitForCompleteFile blocks until path exists and its size is non-zero and
// stable across two consecutive polls (i.e. the writer has finished), or until
// timeout elapses (an error). It absorbs an asynchronous, possibly incremental
// writer like gamescopectl's screenshot path.
func waitForCompleteFile(path string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	var lastSize int64 = -1
	for {
		fi, err := os.Stat(path)
		if err == nil && fi.Size() > 0 {
			if fi.Size() == lastSize {
				return nil // size steady between polls -> write complete
			}
			lastSize = fi.Size()
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("file %s not complete within %s", path, timeout)
		}
		time.Sleep(250 * time.Millisecond)
	}
}

// Shoot saves a screenshot for evidence/authoring via gamescopectl. It is
// best-effort by design (every caller in executor.go discards its error
// with `_ = d.Shoot(...)`): a missing screenshot must never abort a route
// that is otherwise progressing fine.
func (d *deviceDriver) Shoot(label string) error {
	if err := os.MkdirAll(d.shotDir, 0o755); err != nil {
		return err
	}
	abs, err := filepath.Abs(filepath.Join(d.shotDir, fmt.Sprintf("%s-%d.png", label, time.Now().UnixMilli())))
	if err != nil {
		return err
	}
	cmd := exec.Command("gamescopectl", "screenshot", abs)
	cmd.Env = append(os.Environ(), "XDG_RUNTIME_DIR=/run/user/1000")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("gamescopectl screenshot %s: %w (%s)", abs, err, strings.TrimSpace(string(out)))
	}
	return nil
}
