package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/platform"
)

func TestGamerunSessionGate(t *testing.T) {
	// mismatch -> abort, message names game + fix
	h, p, abort := gamerunSessionGate("metro-exodus", "gamescope", "desktop")
	if !abort {
		t.Fatal("gamescope vs desktop should abort")
	}
	if !strings.Contains(h, "session=gamescope") || !strings.Contains(h, "required: desktop") {
		t.Errorf("header missing mode: %q", h)
	}
	if !strings.Contains(p, "metro-exodus") || !strings.Contains(strings.ToLower(p), "desktop") {
		t.Errorf("problem not actionable: %q", p)
	}

	// ok -> no abort, no problem
	if _, p, abort := gamerunSessionGate("alien-isolation", "gamescope", "any"); abort || p != "" {
		t.Errorf("any should proceed cleanly; abort=%v problem=%q", abort, p)
	}

	// unknown -> warn, proceed
	_, p, abort = gamerunSessionGate("metro-exodus", "unknown", "desktop")
	if abort {
		t.Error("unknown session should warn, not abort")
	}
	if p == "" {
		t.Error("unknown session should emit a warning line")
	}
}

func TestBuildLauncherSignature(t *testing.T) {
	// No detect block -> nil (executor falls back to a timed clear).
	if got := buildLauncherSignature(gamerecipe.Launcher{Clear: "btn:a"}, "recipes/games"); got != nil {
		t.Errorf("buildLauncherSignature with no Detect = %+v; want nil", got)
	}
	// With a detect block -> resolved signature, Dismiss taken from Clear.
	l := gamerecipe.Launcher{
		Clear:  "btn:a",
		Detect: &gamerecipe.LauncherDetect{Reference: "assets/l.png", Region: [4]float64{0.1, 0.14, 0.36, 0.24}, Threshold: 0.10},
	}
	got := buildLauncherSignature(l, "recipes/games")
	if got == nil {
		t.Fatal("buildLauncherSignature with Detect = nil")
	}
	if got.Reference != filepath.Join("recipes/games", "assets/l.png") {
		t.Errorf("Reference = %q; want it resolved against the recipe dir", got.Reference)
	}
	if got.Dismiss != "btn:a" || got.Threshold != 0.10 || got.Region != [4]float64{0.1, 0.14, 0.36, 0.24} {
		t.Errorf("fields not copied through: %+v", got)
	}
}

func TestWaitForCompleteFileMissing(t *testing.T) {
	// A path that never appears must error at the timeout, not hang or succeed.
	start := time.Now()
	err := waitForCompleteFile(filepath.Join(t.TempDir(), "nope.png"), 500*time.Millisecond)
	if err == nil {
		t.Fatal("waitForCompleteFile = nil for a file that never appears")
	}
	if time.Since(start) < 400*time.Millisecond {
		t.Errorf("returned before the timeout elapsed (%s)", time.Since(start))
	}
}

func TestWaitForCompleteFileStable(t *testing.T) {
	p := filepath.Join(t.TempDir(), "shot.png")
	if err := os.WriteFile(p, []byte("done"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := waitForCompleteFile(p, 2*time.Second); err != nil {
		t.Fatalf("waitForCompleteFile on a present, stable file = %v", err)
	}
}

func TestWaitForCompleteFileWaitsForGrowingWriter(t *testing.T) {
	// Simulate an async writer that appears late and grows, like gamescopectl:
	// the helper must not return until the size stops changing.
	p := filepath.Join(t.TempDir(), "growing.png")
	go func() {
		time.Sleep(300 * time.Millisecond)
		_ = os.WriteFile(p, []byte("aaa"), 0o644)
		time.Sleep(300 * time.Millisecond)
		_ = os.WriteFile(p, []byte("aaaaaaaaaa"), 0o644) // grew
	}()
	start := time.Now()
	if err := waitForCompleteFile(p, 5*time.Second); err != nil {
		t.Fatalf("waitForCompleteFile = %v", err)
	}
	// It must have waited for the file to appear (>=300ms) rather than erroring.
	if time.Since(start) < 300*time.Millisecond {
		t.Errorf("returned too early (%s) — did not wait for the writer", time.Since(start))
	}
	if b, _ := os.ReadFile(p); len(b) != 10 {
		t.Errorf("returned before final write settled (size %d, want 10)", len(b))
	}
}

// TestRunGamerunRouteNotFoundStillWritesTerminalStatus proves the fix for
// review Finding 1: the menu-nav "route not found" early return (previously
// at gamerun_cmd.go:282-286) now assigns the shared `err` before returning,
// so the deferred Finish(false, ...) actually fires. Before this fix, this
// exit path left NO status file behind at all (Terminal was never set to
// true), which is indistinguishable, to a reattaching client, from a run
// still in progress - the exact ambiguity --status-file exists to prevent.
//
// This drives runGamerun end-to-end (not just the unit-level defer wiring)
// with a minimal recipe (one platform section keyed by the actual
// runtime.GOOS so PlatformFor resolves on whatever OS runs this test) whose
// declared route does not exist in an otherwise-empty --routes dir, and an
// explicit --device/--platform so device/platform detection (which reads the
// real host) is never exercised.
func TestRunGamerunRouteNotFoundStillWritesTerminalStatus(t *testing.T) {
	dir := t.TempDir()
	recipeDir := filepath.Join(dir, "recipes")
	routeDir := filepath.Join(dir, "routes") // deliberately left empty
	if err := os.MkdirAll(recipeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(routeDir, 0o755); err != nil {
		t.Fatal(err)
	}

	recipeYAML := fmt.Sprintf("id: teststatusgame\nappid: \"999999\"\nplatforms:\n  %s:\n    route: route-that-does-not-exist\n", runtime.GOOS)
	if err := os.WriteFile(filepath.Join(recipeDir, "teststatusgame.yaml"), []byte(recipeYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	ladderPath := filepath.Join(dir, "ladder.yaml")
	if err := os.WriteFile(ladderPath, []byte("game: teststatusgame\nrungs:\n  - {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	statusPath := filepath.Join(dir, "status.json")
	code := runGamerun([]string{
		"--game", "teststatusgame",
		"--ladder", ladderPath,
		"--recipes", recipeDir,
		"--routes", routeDir,
		"--device", "test-device",
		"--platform", "test-platform",
		"--status-file", statusPath,
	})
	if code != 1 {
		t.Fatalf("runGamerun() = %d, want 1 (route not found)", code)
	}

	raw, err := os.ReadFile(statusPath)
	if err != nil {
		t.Fatalf("expected a status file to exist even on this early-return failure path, but ReadFile failed: %v", err)
	}
	var s gamerun.Status
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatalf("status file is not valid JSON (%v): %s", err, raw)
	}
	if !s.Terminal {
		t.Error("Terminal = false; the route-not-found exit path must still write a terminal status (Finding 1)")
	}
	if s.OK {
		t.Error("OK = true, want false: the run failed")
	}
	if !strings.Contains(s.Error, "route-that-does-not-exist") {
		t.Errorf("Error = %q, want it to mention the missing route", s.Error)
	}
}

// readStatusFile reads a --status-file back, failing the test if it is missing
// or not valid JSON. "Missing" is always a failure worth reporting loudly: to
// the Loadkit client, which never sees this process's exit code, no file is
// indistinguishable from a run still in progress.
func readStatusFile(t *testing.T, path string) gamerun.Status {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("expected a status file at %s: %v", path, err)
	}
	var s gamerun.Status
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatalf("status file is not valid JSON (%v): %s", err, raw)
	}
	return s
}

// TestFinishFromSummaryFailedPassesAreNotOK is the regression guard for the
// review finding that the status file reported ok:true for a run in which every
// pass failed. All three dispatches called Finish(true, "") as soon as the
// executor loop returned a nil error - which it does even when it recorded a
// failure for every pass - and then returned exit code 1 two lines later. The
// process said "failed" and the file said "succeeded", and the detached client
// only ever reads the file.
func TestFinishFromSummaryFailedPassesAreNotOK(t *testing.T) {
	p := filepath.Join(t.TempDir(), "status.json")
	sw := gamerun.NewStatusWriter(p, "cyberpunk2077-1")
	finishFromSummary(sw, gamerun.Summary{Rungs: 1, Passes: 0, Failures: []string{
		"rung 0 pass 1 launch: steam not found",
		"rung 0 pass 2 result: timed out",
	}})

	s := readStatusFile(t, p)
	if !s.Terminal {
		t.Error("Terminal = false; Finish must always mark the file terminal")
	}
	if s.OK {
		t.Error("OK = true for a run in which every pass failed and zero bundles were produced")
	}
	if s.Error == "" {
		t.Fatal("Error is empty; a failed run must say what failed - the per-failure lines go to stderr, " +
			"which a detached client never sees")
	}
	if !strings.Contains(s.Error, "steam not found") || !strings.Contains(s.Error, "timed out") {
		t.Errorf("Error = %q, want every recorded failure", s.Error)
	}
	if s.Phase != "failed" {
		t.Errorf("Phase = %q, want failed", s.Phase)
	}
}

// TestFinishFromSummaryCleanRunIsOK is the other half: a run with no recorded
// failures must still report ok:true with an empty error, so the gate above did
// not simply make every run look failed.
func TestFinishFromSummaryCleanRunIsOK(t *testing.T) {
	p := filepath.Join(t.TempDir(), "status.json")
	sw := gamerun.NewStatusWriter(p, "cyberpunk2077-1")
	finishFromSummary(sw, gamerun.Summary{Rungs: 2, Passes: 6})

	s := readStatusFile(t, p)
	if !s.Terminal || !s.OK {
		t.Errorf("Terminal=%v OK=%v, want true/true for a run with no failures", s.Terminal, s.OK)
	}
	if s.Error != "" {
		t.Errorf("Error = %q, want empty", s.Error)
	}
}

// TestEmitBundleEventsCarryTheBundlesOwnIdentity pins the fix for the finding
// that bundle_sealed/pass_imported carried a descriptive string ("rung 0 pass
// 1") instead of the bundle's identity, leaving nothing in the status file that
// correlates with anything on disk. The project rule is "no number without a
// bundle hash"; a console cannot honour it if the file carries neither the hash
// nor a matching run id.
func TestEmitBundleEventsCarryTheBundlesOwnIdentity(t *testing.T) {
	p := filepath.Join(t.TempDir(), "status.json")
	// The status file's own run id names the INVOCATION - one gamerun seals many
	// bundles - so it deliberately does not match any single bundle. The per-pass
	// events are what carry the per-bundle identity.
	sw := gamerun.NewStatusWriter(p, "cyberpunk2077-1754160000")
	m := bundle.Manifest{
		RunID:      "import-devA-platB-cyberpunk2077-p1-0123456789ab",
		BundleHash: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
	}
	emitBundleEvents(sw, m)

	s := readStatusFile(t, p)
	var imported, sealed string
	for _, e := range s.Events {
		switch e.Kind {
		case "pass_imported":
			imported = e.Detail
		case "bundle_sealed":
			sealed = e.Detail
		}
	}
	if imported != m.RunID {
		t.Errorf("pass_imported Detail = %q, want the sealed bundle's run id %q (what names the "+
			"bundle dir and the index row)", imported, m.RunID)
	}
	if sealed != m.BundleHash {
		t.Errorf("bundle_sealed Detail = %q, want the real bundle hash %q", sealed, m.BundleHash)
	}
	// The two events are kept distinct on purpose (find vs. verify); identical
	// details would make one of them dead weight, which is how the old
	// "rung N pass M" pair read.
	if imported == sealed {
		t.Error("pass_imported and bundle_sealed carry identical details; they must answer " +
			"different questions (which bundle / which bytes) or be collapsed into one event")
	}
}

// TestHandOffStatusDisarmsTheCallersDefer covers the landmine removal at the
// standalone/fixed_route dispatch: runGamerun's deferred Finish closes over its
// own `err` and is registered BEFORE those dispatches, each of which writes its
// own terminal state. That was safe only because `err` happens to be nil at the
// dispatch lines; a future tolerated-error assignment in between would have
// stamped "failed" over a sub-function's Finish(true, ...). Handing the writer
// over nils the caller's variable, so its defer is a no-op receiver by
// contract, whatever `err` holds.
func TestHandOffStatusDisarmsTheCallersDefer(t *testing.T) {
	p := filepath.Join(t.TempDir(), "status.json")
	sw := gamerun.NewStatusWriter(p, "run-1")

	owned := handOffStatus(&sw)
	if owned == nil {
		t.Fatal("handOffStatus returned nil; the callee must receive the live writer")
	}
	if sw != nil {
		t.Fatal("handOffStatus left the caller's writer armed; its deferred Finish could still " +
			"overwrite the callee's terminal state")
	}
	// Simulate the caller's defer firing after the handoff: it must write nothing.
	_ = sw.Finish(false, "an error the callee already handled")
	if _, err := os.Stat(p); err == nil {
		t.Fatal("the disarmed caller wrote a terminal status anyway")
	}
	// ...while the handed-off writer is fully live.
	_ = owned.Finish(true, "")
	if s := readStatusFile(t, p); !s.Terminal || !s.OK {
		t.Errorf("handed-off writer produced Terminal=%v OK=%v, want true/true", s.Terminal, s.OK)
	}
}

// TestRunGamerunSessionGateRefusalWritesTerminalStatus covers the refusal path
// singled out in review as the likeliest operator error of the seven that wrote
// no status file at all: the session-mode gate (running a desktop-only
// benchmark under gamescope, or a game-mode-only one on a desktop). It returned
// 1 before the status writer was ever constructed, so a detached client saw no
// file - indistinguishable from a run still in flight.
//
// The mismatch is made deterministic rather than assumed: XDG_SESSION_TYPE is
// forced so detectSession can never fall through to "unknown" (which is
// unverifiable, and warns instead of aborting), then requires_session is chosen
// to be the opposite of whatever this machine actually reports, and the
// mismatch is asserted through platform.SessionSatisfies before the run. That
// keeps the test honest on a dev Mac, a desktop-session Linux box, and a
// gamescope Steam Machine alike.
func TestRunGamerunSessionGateRefusalWritesTerminalStatus(t *testing.T) {
	t.Setenv("XDG_SESSION_TYPE", "wayland")
	info, derr := platform.Detect(os.DirFS("/"))
	if derr != nil {
		t.Fatalf("platform.Detect: %v", derr)
	}
	required := "game"
	if info.Session == "gamescope" {
		required = "desktop"
	}
	if verdict, why := platform.SessionSatisfies(info.Session, required); verdict != platform.SessionMismatch {
		t.Fatalf("test precondition failed: live session %q vs requires_session %q is %v (%s), want a mismatch",
			info.Session, required, verdict, why)
	}

	dir := t.TempDir()
	recipeDir := filepath.Join(dir, "recipes")
	if err := os.MkdirAll(recipeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	recipeYAML := fmt.Sprintf("id: testgategame\nappid: \"999999\"\nrequires_session: %s\nplatforms:\n  %s:\n    route: main\n",
		required, runtime.GOOS)
	if err := os.WriteFile(filepath.Join(recipeDir, "testgategame.yaml"), []byte(recipeYAML), 0o644); err != nil {
		t.Fatal(err)
	}
	ladderPath := filepath.Join(dir, "ladder.yaml")
	if err := os.WriteFile(ladderPath, []byte("game: testgategame\nrungs:\n  - {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	statusPath := filepath.Join(dir, "status.json")
	code := runGamerun([]string{
		"--game", "testgategame",
		"--ladder", ladderPath,
		"--recipes", recipeDir,
		"--routes", filepath.Join(dir, "routes-that-are-never-reached"),
		"--device", "test-device",
		"--platform", "test-platform",
		"--status-file", statusPath,
	})
	if code != 1 {
		t.Fatalf("runGamerun() = %d, want 1 (session-mode gate refusal)", code)
	}

	s := readStatusFile(t, statusPath)
	if !s.Terminal {
		t.Error("Terminal = false; the session-gate refusal must still write a terminal status - " +
			"to a client that does not watch the process, no terminal file means \"still running\"")
	}
	if s.OK {
		t.Error("OK = true, want false: the run was refused")
	}
	if !strings.Contains(s.Error, "testgategame") || !strings.Contains(s.Error, required) {
		t.Errorf("Error = %q, want the operator-actionable gate message (game + required session)", s.Error)
	}
	// The eager first write happens before any refusal, so the history is not
	// empty either - a client can tell "refused at startup" from "wrote nothing".
	if len(s.Events) == 0 {
		t.Error("Events is empty; the eager startup snapshot should be in the history")
	}
}

// TestRunGamerunUnwritableStatusFileWarnsOnceAndRunsOn proves the second half
// of the same fix: a --status-file pointing into a path that cannot be created
// fails on the eager first write, surfacing the error ONCE on stderr - and, per
// the standing rule that a status-file problem must never abort a benchmark,
// does not change what the command does (here: still exits 1 for the unrelated
// "game not found" refusal). The status writer now creates missing directories,
// so we block it with a parent that is a regular file, not a directory.
func TestRunGamerunUnwritableStatusFileWarnsOnceAndRunsOn(t *testing.T) {
	dir := t.TempDir()
	recipeDir := filepath.Join(dir, "recipes")
	if err := os.MkdirAll(recipeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	blocker := filepath.Join(dir, "blocker")
	if err := os.WriteFile(blocker, []byte("blocker"), 0o644); err != nil {
		t.Fatal(err)
	}
	statusPath := filepath.Join(blocker, "status.json")

	old := os.Stderr
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stderr = w
	code := runGamerun([]string{
		"--game", "nosuchgame",
		"--ladder", filepath.Join(dir, "ladder.yaml"),
		"--recipes", recipeDir,
		"--device", "test-device",
		"--platform", "test-platform",
		"--status-file", statusPath,
	})
	_ = w.Close()
	os.Stderr = old
	stderr, _ := io.ReadAll(r)

	if code != 1 {
		t.Fatalf("runGamerun() = %d, want 1 (game not found); an unwritable status file must not "+
			"change the command's outcome", code)
	}
	if n := strings.Count(string(stderr), "cannot write --status-file"); n != 1 {
		t.Errorf("status-file warning appeared %d times, want exactly 1 (loud once, not silent "+
			"forever and not once per write). stderr:\n%s", n, stderr)
	}
}

// TestRunGamerunForwardsCacheWarmedToFixedRouteDispatch pins the flag -> opts
// wiring at runGamerun's fixed_route dispatch site (the `cacheWarmed:
// *cacheWarmed` line) - the exact line the original --cache-warmed bug was
// missing. Every other test covering this path
// (TestFixedRoutePassImportOptionsCarriesCacheWarmed and its siblings, in
// fixedroute_cmd_test.go) builds a fixedRouteCmdOpts BY HAND, so none of them
// exercise the dispatch literal itself: deleting `cacheWarmed: *cacheWarmed`
// from it left the rest of the package green.
//
// runFixedRouteGamerunFn is substituted so the real runFixedRouteGamerun -
// which reaches Steam/gamescope/MangoHud - never runs; the fake only records
// the fixedRouteCmdOpts runGamerun actually built.
func TestRunGamerunForwardsCacheWarmedToFixedRouteDispatch(t *testing.T) {
	orig := runFixedRouteGamerunFn
	defer func() { runFixedRouteGamerunFn = orig }()

	var captured fixedRouteCmdOpts
	var called bool
	runFixedRouteGamerunFn = func(recipe gamerecipe.GameRecipe, plat gamerecipe.Platform, o fixedRouteCmdOpts) int {
		captured = o
		called = true
		return 0
	}

	dir := t.TempDir()
	recipeDir := filepath.Join(dir, "recipes")
	if err := os.MkdirAll(recipeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	recipeYAML := fmt.Sprintf("id: testfixedroutegame\nappid: \"999999\"\nkind: fixed_route\nplatforms:\n  %s:\n    route: some-route\n", runtime.GOOS)
	if err := os.WriteFile(filepath.Join(recipeDir, "testfixedroutegame.yaml"), []byte(recipeYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	code := runGamerun([]string{
		"--game", "testfixedroutegame",
		"--recipes", recipeDir,
		"--device", "test-device",
		"--platform", "test-platform",
		"--cache-warmed",
	})
	if !called {
		t.Fatal("runFixedRouteGamerunFn was never called; test precondition failed (recipe did not reach the fixed_route dispatch)")
	}
	if code != 0 {
		t.Fatalf("runGamerun() = %d, want 0 (the substituted dispatch returns 0)", code)
	}
	if !captured.cacheWarmed {
		t.Error("fixedRouteCmdOpts.cacheWarmed = false with --cache-warmed passed on the command line; " +
			"runGamerun's fixed_route dispatch must forward *cacheWarmed the same way it forwards " +
			"buildID/settings/curatedIsMine/etc.")
	}
}

// TestRunGamerunFixedRouteDispatchDefaultsCacheWarmedFalse is the other half:
// with no --cache-warmed given, the dispatch must forward false, not leave it
// ambiguous or default it true.
func TestRunGamerunFixedRouteDispatchDefaultsCacheWarmedFalse(t *testing.T) {
	orig := runFixedRouteGamerunFn
	defer func() { runFixedRouteGamerunFn = orig }()

	var captured fixedRouteCmdOpts
	var called bool
	runFixedRouteGamerunFn = func(recipe gamerecipe.GameRecipe, plat gamerecipe.Platform, o fixedRouteCmdOpts) int {
		captured = o
		called = true
		return 0
	}

	dir := t.TempDir()
	recipeDir := filepath.Join(dir, "recipes")
	if err := os.MkdirAll(recipeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	recipeYAML := fmt.Sprintf("id: testfixedroutegame2\nappid: \"999999\"\nkind: fixed_route\nplatforms:\n  %s:\n    route: some-route\n", runtime.GOOS)
	if err := os.WriteFile(filepath.Join(recipeDir, "testfixedroutegame2.yaml"), []byte(recipeYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	code := runGamerun([]string{
		"--game", "testfixedroutegame2",
		"--recipes", recipeDir,
		"--device", "test-device",
		"--platform", "test-platform",
		// --cache-warmed deliberately omitted
	})
	if !called {
		t.Fatal("runFixedRouteGamerunFn was never called; test precondition failed")
	}
	if code != 0 {
		t.Fatalf("runGamerun() = %d, want 0", code)
	}
	if captured.cacheWarmed {
		t.Error("fixedRouteCmdOpts.cacheWarmed = true with no --cache-warmed given; the default must stay false")
	}
}

func TestBuildModalSignatures(t *testing.T) {
	modals := []gamerecipe.Modal{{
		Name:      "cd",
		Reference: "assets/cd.png",
		Region:    [4]float64{0.1, 0.2, 0.3, 0.4},
		Threshold: 0.14,
		Dismiss:   "btn:a",
	}}
	got := buildModalSignatures(modals, "recipes/games")
	sig, ok := got["cd"]
	if !ok {
		t.Fatal("cd signature missing")
	}
	if sig.Reference != filepath.Join("recipes/games", "assets/cd.png") {
		t.Errorf("Reference = %q; want it resolved against the recipe dir", sig.Reference)
	}
	if sig.Dismiss != "btn:a" || sig.Threshold != 0.14 || sig.Region != [4]float64{0.1, 0.2, 0.3, 0.4} {
		t.Errorf("fields not copied through: %+v", sig)
	}
}

// A leftover journal whose restore cannot complete must stop the run before anything else: exit 1
// and a terminal ok:false status file, never a run stacked on overrides that can't be put back.
func TestRunGamerunRefusesWhenALeftoverJournalCannotBeRestored(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	target := filepath.Join(dir, "dxvk.conf")
	if err := os.MkdirAll(target, 0o755); err != nil { // a directory: reading/writing it as a file fails
		t.Fatal(err)
	}
	journal := fmt.Sprintf(`{"run_id":"crashed","entries":[{"path":%q,"written_sha256":"00"}]}`, target)
	if err := os.WriteFile(filepath.Join(dir, "limiters-journal.json"), []byte(journal), 0o644); err != nil {
		t.Fatal(err)
	}
	statusPath := filepath.Join(dir, "status.json")
	code := runGamerun([]string{
		"--game", "anything",
		"--store", store,
		"--device", "test-device",
		"--platform", "test-platform",
		"--status-file", statusPath,
	})
	if code != 1 {
		t.Fatalf("runGamerun() = %d, want 1", code)
	}
	s := readStatusFile(t, statusPath)
	if !s.Terminal || s.OK {
		t.Fatalf("want terminal ok:false, got %+v", s)
	}
	if _, err := os.Stat(filepath.Join(dir, "limiters-journal.json")); err != nil {
		t.Fatal("the journal must be kept for a later retry")
	}
}

// --uncap only does anything for standalone_benchmark recipes; for any other kind rigbench says so
// once on stderr and runs with the limiters in place.
func TestRunGamerunWarnsThatUncapIsStandaloneOnly(t *testing.T) {
	orig := runFixedRouteGamerunFn
	defer func() { runFixedRouteGamerunFn = orig }()
	runFixedRouteGamerunFn = func(gamerecipe.GameRecipe, gamerecipe.Platform, fixedRouteCmdOpts) int { return 0 }

	dir := t.TempDir()
	recipeDir := filepath.Join(dir, "recipes")
	if err := os.MkdirAll(recipeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	recipeYAML := fmt.Sprintf("id: testfixedroutegame\nappid: \"999999\"\nkind: fixed_route\nlimiters:\n  game_settings:\n    VSync: \"0\"\nplatforms:\n  %s:\n    route: some-route\n", runtime.GOOS)
	if err := os.WriteFile(filepath.Join(recipeDir, "testfixedroutegame.yaml"), []byte(recipeYAML), 0o644); err != nil {
		t.Fatal(err)
	}
	var code int
	_, stderr := captureOutput(t, func() {
		code = runGamerun([]string{
			"--game", "testfixedroutegame",
			"--recipes", recipeDir,
			"--store", filepath.Join(dir, "index.sqlite"),
			"--device", "test-device",
			"--platform", "test-platform",
			"--uncap",
		})
	})
	if code != 0 {
		t.Fatalf("runGamerun() = %d, want 0 (the run continues)", code)
	}
	want := "rigbench gamerun: --uncap is only supported for standalone_benchmark recipes; running with limiters in place"
	if strings.Count(stderr, want) != 1 {
		t.Fatalf("want the warning once on stderr, got %q", stderr)
	}
}
