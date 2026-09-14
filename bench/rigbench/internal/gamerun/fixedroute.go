package gamerun

import (
	"fmt"
	"os"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/screendetect"
)

// This is the fixed_route executor: benchmark a game with NO built-in benchmark
// by loading a rigbench-curated save, holding a deterministic camera over a busy
// scene while MangoHud logs, and slicing that window into an importable trace.
// Design: docs/superpowers/specs/2026-07-26-fixed-route-capture-design.md.
//
// It is a sibling of Execute (menu-nav) and ExecuteStandalone (trigger-file). The
// difference that makes it worth its own file is the SAFETY PROTOCOL around the
// user's save data — the loop's real job is to run that protocol correctly even
// when a pass crashes. The device-specific pieces (arming MangoHud, disabling
// Steam Cloud, driving the camera, finding + slicing the log) are injected hooks,
// so this loop is pure and the ordering below is unit-tested.

// SaveGuard swaps the game's save dir between the user's saves and the curated
// benchmark save. saveswap.Swapper satisfies it. Recover cleans any swap left by
// a crashed run; Install backs up the user's saves and installs the curated one;
// Restore puts the user's saves back (idempotent).
type SaveGuard interface {
	Recover() error
	Install(curatedDir string) error
	Restore() error
}

// CloudGuard disables/re-enables Steam Cloud sync for the app. This is
// NON-NEGOTIABLE and separate from SaveGuard: without it, installing our save
// would sync to the user's cloud and overwrite their real saves on every device.
type CloudGuard interface {
	Disable() error
	Enable() error
}

// FixedPlan is a fully-resolved fixed_route run.
type FixedPlan struct {
	Game       gamerecipe.GameRecipe
	Platform   gamerecipe.Platform
	Route      route.Route
	CuratedDir string // the curated benchmark save directory to install
}

// FixedOptions injects the device-specific mechanics + the import hook, so the
// orchestration/safety loop stays pure. All are required on device; tests fake
// them.
type FixedOptions struct {
	Passes int // how many measured passes (defaults to 3 if <1)

	// SkipSaveSwap takes the ADDITIVE path: do NOT back up / install / restore the
	// save dir at all. For cloud-heavy games where the benchmark scene is injected
	// additively as the newest save (so CONTINUE loads it) and swapping would fight
	// Steam Cloud. When true, the SaveGuard/CloudGuard and VerifyIsolation are unused.
	SkipSaveSwap bool

	// Runner executes a route's non-capture steps (defaults to RunRoute).
	Runner func(d Driver, r route.Route, o RunOptions) error

	// Modals is the active platform's dismiss-guard signature map (name ->
	// signature), passed through to the pre-capture and teardown routes so a
	// dismiss:<name> step can detect and clear a blocking dialog. Mirrors
	// ExecOptions.Modals; nil (the default) means the route declares none.
	Modals map[string]screendetect.Signature

	// Checkpoints is the active platform's checkpoint signature map (name ->
	// signature), passed through to the pre-capture and teardown routes so an
	// expect:<name> step can assert a scene is actually on screen before
	// proceeding. Mirrors ExecOptions.Checkpoints; nil (the default) means the
	// route declares none, so any expect: step hard-fails with "no signature
	// named", exactly as it does in the menu-nav path.
	Checkpoints map[string]screendetect.Signature

	// Launch arms MangoHud and launches the game for one pass.
	Launch func() error
	// LoadWait is how long to wait after Launch before driving (defaults 60s).
	LoadWait time.Duration
	// Hold performs the measured window: it drives the camera for the capture's
	// duration (stationary, or a constant orbit) and returns the wall-clock
	// [start,end] bounds of what it measured.
	Hold func(d Driver, c route.Capture) (capStart, capEnd time.Time, err error)
	// FindLog returns the newest MangoHud CSV produced at/after `since` (the
	// pass's launch time), so the right session log is sliced.
	FindLog func(since time.Time) (rawLog string, err error)
	// Slice carves the capture window out of rawLog into an importable CSV.
	Slice func(rawLog string, capStart, capEnd time.Time) (slicedPath string, frames int, err error)
	// OnPass imports one pass's sliced CSV into a sealed bundle.
	OnPass func(pass int, slicedCSV string) error
	// Quit stops the game between passes (steam://close + wait-gone).
	Quit func() error

	// Status, when non-nil, receives a transition per state change - same
	// contract as Execute's ExecOptions.Status (see status.go). This path's
	// distinctive, worth-their-own-event stages are the save-swap and Steam
	// Cloud guard: cloud_guard_disabled, save_installed, save_restored,
	// cloud_guard_enabled - that is where a run most often stops, since it is
	// the safety protocol around the user's real save data. The two cleanup
	// claims have failure counterparts - save_restore_failed and
	// cloud_guard_enable_failed, each carrying the error text in Detail -
	// because a cleanup that did not happen must never be reported as one that
	// did. Nil is the normal case and every Emit call tolerates it.
	Status *StatusWriter

	// VerifyIsolation (optional) confirms the swapped-in curated save is still the
	// ONLY save present after launch — i.e. Steam Cloud did NOT re-sync the user's
	// other saves back into the dir. Steam Cloud cannot be disabled from outside
	// the Steam client, so when it is left on it silently re-populates the save
	// dir on launch, which (a) makes the route load the wrong save and (b) risks
	// the on-exit cloud upload. When set, it is called after LoadWait (cloud syncs
	// during launch) and BEFORE the route drives a load; a non-nil error aborts the
	// pass loudly instead of capturing the wrong scene. The deferred Restore still
	// protects the user's saves. nil = skip the check (e.g. games without cloud).
	VerifyIsolation func() error
}

// ExecuteFixedRoute runs the fixed_route protocol. The ordering is the point:
//
//	recover any crashed swap  →  DISABLE Steam Cloud  →  install curated save
//	→  [ N passes ]  →  restore user saves  →  RE-ENABLE Steam Cloud
//
// Restore and cloud re-enable are deferred so they run on success, failure, AND
// panic — and restore is registered AFTER cloud-enable so it runs FIRST (LIFO),
// guaranteeing the user's real saves are back on disk before cloud can re-sync.
// If Steam Cloud cannot be disabled, the run ABORTS before installing anything:
// a run is never worth risking the user's saves.
func ExecuteFixedRoute(p FixedPlan, d Driver, saves SaveGuard, cloud CloudGuard, o FixedOptions) (Summary, error) {
	var sum Summary
	if o.Passes < 1 {
		o.Passes = 3
	}
	if o.Runner == nil {
		o.Runner = RunRoute
	}
	if o.LoadWait == 0 {
		o.LoadWait = 60 * time.Second
	}

	// Validate the route up front: exactly one capture step splits pre-capture
	// (menu nav to the scene) from teardown. A route that measures nothing must
	// never launch a game or touch a save.
	capture, capIdx, err := route.SingleCapture(p.Route.Steps)
	if err != nil {
		return sum, fmt.Errorf("fixed_route %s: %w", p.Game.ID, err)
	}
	pre := route.Route{Name: p.Route.Name + ":pre", Steps: p.Route.Steps[:capIdx]}
	post := route.Route{Name: p.Route.Name + ":teardown", Steps: p.Route.Steps[capIdx+1:]}

	// The save-swap (remove the user's saves → install only the curated one →
	// restore) is the isolation mechanism for games WITHOUT cloud, or with cloud
	// disabled. For cloud-heavy games (many saves + Steam Cloud on, e.g.
	// Starfield) it fights cloud: removing saves risks the on-exit upload nuking
	// them, and cloud re-syncs them back anyway. SkipSaveSwap takes the ADDITIVE
	// path instead — never touch the user's save dir at all; the benchmark scene
	// is expected to be the newest save (injected additively as a new slot by the
	// operator/caller), which the route loads via CONTINUE. Nothing is removed, so
	// nothing can be lost or nuked, and cloud can stay on.
	if !o.SkipSaveSwap {
		// Step 0: undo any swap a crashed run left behind, BEFORE touching anything
		// else, so a previous crash never leaves the user swapped out.
		if err := saves.Recover(); err != nil {
			return sum, fmt.Errorf("fixed_route %s: recovering prior swap: %w", p.Game.ID, err)
		}

		// Step 1: guard Steam Cloud FIRST. Re-enable is deferred immediately so
		// cloud is always left as we found it, even if we abort below.
		if err := cloud.Disable(); err != nil {
			_ = cloud.Enable()
			return sum, fmt.Errorf("fixed_route %s: cannot disable Steam Cloud (%w); refusing to run — "+
				"installing the benchmark save could overwrite your real saves on every device", p.Game.ID, err)
		}
		o.Status.Emit("cloud_guard_disabled", "")
		// The Enable() defer's own Emit runs even on a later panic/abort, exactly
		// like Enable() itself - a reattaching client should see cloud got put
		// back regardless of how the run ended.
		//
		// What it must NOT do is ASSERT that it got put back when it did not.
		// Enable() really can fail (Steam killed mid-run, the client refusing
		// commands while shutting down), and this file's CloudGuard doc calls the
		// cloud guard NON-NEGOTIABLE for a concrete reason: with cloud left
		// disabled, or with the guard's own state half-applied, the next thing to
		// touch this app's save data can overwrite the user's real saves on every
		// device. A status file that says "cloud_guard_enabled" when it is not
		// sends the operator away believing the machine was left as found.
		//
		// The error is still NOT returned. That is deliberate and unchanged: this
		// runs in a defer, the passes that already completed produced valid
		// numbers, and turning cleanup into a run failure would change control
		// flow that the rest of the protocol depends on. It is reported instead -
		// on stderr for an attended operator, and as a DISTINCT terminal-ish
		// event for the detached client that never sees stderr at all.
		defer func() {
			if cerr := cloud.Enable(); cerr != nil {
				fmt.Fprintf(os.Stderr, "fixed_route %s: WARNING - re-enabling Steam Cloud FAILED (%v); "+
					"Steam Cloud may still be disabled for this app - check it before playing\n", p.Game.ID, cerr)
				o.Status.Emit("cloud_guard_enable_failed", cerr.Error())
				return
			}
			o.Status.Emit("cloud_guard_enabled", "")
		}()

		// Step 2+3: back up the user's saves and install the curated one. Restore
		// is deferred BEFORE Install runs (and after cloud.Enable was deferred, so
		// LIFO runs restore first), so even a PARTIAL install — backup made, copy
		// failed — is unwound and the user's saves come back. Restore is
		// idempotent, so registering it before a fully-failed install (which made
		// no backup) is a harmless no-op.
		//
		// As with the cloud guard above, the ignored error stays ignored (a
		// cleanup failure must not become the run's control flow) but the
		// POSITIVE CLAIM does not get made unless it is true: a failed Restore
		// leaves the user's real saves displaced by the curated benchmark save,
		// which is the single most damaging outcome this whole protocol exists to
		// prevent, and "save_restored" in the status file would tell a detached
		// client the exact opposite of what happened.
		defer func() {
			if rerr := saves.Restore(); rerr != nil {
				fmt.Fprintf(os.Stderr, "fixed_route %s: WARNING - restoring your saves FAILED (%v); "+
					"the curated benchmark save may still be installed in the game's save dir - "+
					"restore your backup before playing\n", p.Game.ID, rerr)
				o.Status.Emit("save_restore_failed", rerr.Error())
				return
			}
			o.Status.Emit("save_restored", "")
		}()
		if err := saves.Install(p.CuratedDir); err != nil {
			return sum, fmt.Errorf("fixed_route %s: installing curated save: %w", p.Game.ID, err)
		}
		o.Status.Emit("save_installed", "")
	}

	// Step 4: run the measured passes. A pass failure is recorded and the loop
	// continues; the swap stays in effect across all passes (they all measure the
	// same curated scene) and is unwound once, by the deferred Restore.
	for pass := 1; pass <= o.Passes; pass++ {
		if err := runFixedPass(p, d, capture, pre, post, o, pass); err != nil {
			sum.Failures = append(sum.Failures, fmt.Sprintf("pass %d: %v", pass, err))
			continue
		}
		sum.Passes++
	}
	sum.Rungs = 1
	return sum, nil
}

// runFixedPass executes one measured pass: launch (MangoHud armed) → wait for a
// drivable state → drive to the scene → hold the capture window → teardown →
// quit → find the session log → slice the window → import. Any error aborts the
// pass (the caller records it) but the deferred quit still stops the game so the
// next pass starts clean.
func runFixedPass(p FixedPlan, d Driver, capture route.Capture, pre, post route.Route, o FixedOptions, pass int) (err error) {
	// A new pass is being attempted, whether or not the launch below actually
	// succeeds - this is the "pass_started" boundary.
	o.Status.Emit("pass_started", fmt.Sprintf("pass %d", pass))
	if err := o.Launch(); err != nil {
		return fmt.Errorf("launch: %w", err)
	}
	o.Status.Emit("launch", p.Game.ID)
	launchedAt := time.Now()
	// Always stop the game at the end of the pass, even on error, so a failed
	// pass cannot leave the game running into the next one.
	defer func() { _ = o.Quit() }()

	time.Sleep(o.LoadWait)

	// Guard: if Steam Cloud re-synced the user's other saves back into the dir
	// during launch, the curated-save isolation is broken — abort before driving
	// a load (which would pick the wrong save) or capturing a wrong scene.
	if !o.SkipSaveSwap && o.VerifyIsolation != nil {
		if err := o.VerifyIsolation(); err != nil {
			return fmt.Errorf("save isolation: %w", err)
		}
	}

	if err := o.Runner(d, pre, benchRunOptions(fixedExecOptions(o))); err != nil {
		return fmt.Errorf("pre-capture route: %w", err)
	}

	// The pre-capture route is done; o.Hold now drives the measured window
	// itself (stationary hold or orbit), which is the capture this whole
	// executor exists to take.
	o.Status.Emit("capture_window", "")
	capStart, capEnd, err := o.Hold(d, capture)
	if err != nil {
		return fmt.Errorf("capture hold: %w", err)
	}

	// Teardown steps are best-effort navigation before quit; a teardown failure
	// does not invalidate an already-measured window, so it is logged, not fatal.
	if len(post.Steps) > 0 {
		if terr := o.Runner(d, post, benchRunOptions(fixedExecOptions(o))); terr != nil {
			fmt.Fprintf(os.Stderr, "fixed_route %s pass %d: teardown route failed (non-fatal): %v\n", p.Game.ID, pass, terr)
		}
	}

	rawLog, err := o.FindLog(launchedAt)
	if err != nil {
		return fmt.Errorf("find MangoHud log: %w", err)
	}
	slicedPath, frames, err := o.Slice(rawLog, capStart, capEnd)
	if err != nil {
		return fmt.Errorf("slice capture window: %w", err)
	}
	if frames <= 0 {
		return fmt.Errorf("sliced capture window has no frames (raw log %s, window %s–%s) — "+
			"did MangoHud log this session, and did the scene actually render?", rawLog, capStart, capEnd)
	}
	if err := o.OnPass(pass, slicedPath); err != nil {
		return fmt.Errorf("import: %w", err)
	}
	// pass_imported/bundle_sealed are emitted by OnPass itself, in cmd/rigbench,
	// NOT here. They must carry the bundle's real run id and bundle hash (the
	// project rule is "no number without a bundle hash", and Phase 2's console
	// cannot honour it if the status file carries neither), and only the OnPass
	// closure - which holds the sealed bundle.Manifest doImport returned - can
	// supply those. Emitting them here could only ever repeat what this layer
	// knows, which is a pass number.
	return nil
}

// fixedExecOptions supplies the RunOptions defaults for a fixed_route's nav
// steps, carrying through whatever modal/checkpoint signatures the caller
// wired into FixedOptions (see cmd/rigbench/fixedroute_cmd.go, which builds
// them from the recipe's platform.Modals/platform.Checkpoints exactly as the
// menu-nav path does). A caller that leaves them unset gets nil maps, so any
// expect: step in that fixed route hard-fails with "no signature named",
// exactly as it would in the menu-nav path.
func fixedExecOptions(o FixedOptions) ExecOptions {
	return ExecOptions{Modals: o.Modals, Checkpoints: o.Checkpoints}
}
