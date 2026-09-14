package gamerun

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/screendetect"
)

// rec records the order in which safety + per-pass steps run, so tests can prove
// the swap/cloud protocol is honored (and honored even on failure).
type rec struct{ events []string }

func (r *rec) log(e string) { r.events = append(r.events, e) }

// fakeSaves / fakeCloud satisfy SaveGuard / CloudGuard, recording each call.
type fakeSaves struct {
	r          *rec
	installErr error
	recoverErr error
	restoreErr error
}

func (f *fakeSaves) Recover() error         { f.r.log("recover"); return f.recoverErr }
func (f *fakeSaves) Install(c string) error { f.r.log("install:" + c); return f.installErr }
func (f *fakeSaves) Restore() error         { f.r.log("restore"); return f.restoreErr }

type fakeCloud struct {
	r          *rec
	disableErr error
	enableErr  error
}

func (f *fakeCloud) Disable() error { f.r.log("cloud-disable"); return f.disableErr }
func (f *fakeCloud) Enable() error  { f.r.log("cloud-enable"); return f.enableErr }

// recDriver satisfies Driver; it only records sends here (route steps).
type recDriver struct{ r *rec }

func (d *recDriver) Send(step string) error   { d.r.log("send:" + step); return nil }
func (d *recDriver) Shoot(label string) error { return nil }
func (d *recDriver) Capture() (string, error) { return "", nil }

func spiderRoute() route.Route {
	return route.Route{Name: "spider", Steps: []route.Step{
		{Token: "wait:1"}, {Token: "btn:a"}, {Token: "btn:x"}, {Token: "capture:60"}, {Token: "wait:1"},
	}}
}

func baseOpts(r *rec) FixedOptions {
	return FixedOptions{
		Passes:   2,
		LoadWait: time.Millisecond,
		Runner:   func(d Driver, rt route.Route, o RunOptions) error { r.log("route:" + rt.Name); return nil },
		Launch:   func() error { r.log("launch"); return nil },
		FindLog:  func(since time.Time) (string, error) { r.log("findlog"); return "raw.csv", nil },
		Hold: func(d Driver, c route.Capture) (time.Time, time.Time, error) {
			r.log("hold")
			return time.Unix(100, 0), time.Unix(160, 0), nil
		},
		Slice: func(raw string, s, e time.Time) (string, int, error) {
			r.log("slice:" + raw)
			return "sliced.csv", 3600, nil
		},
		OnPass: func(pass int, sliced string) error { r.log("onpass:" + sliced); return nil },
		Quit:   func() error { r.log("quit"); return nil },
	}
}

func plan() FixedPlan {
	return FixedPlan{
		Game:       gamerecipe.GameRecipe{ID: "spider-man-remastered", AppID: "1817070"},
		Route:      spiderRoute(),
		CuratedDir: "cache/spider-benchmark",
	}
}

func TestFixedRouteHappyPathOrdering(t *testing.T) {
	r := &rec{}
	saves := &fakeSaves{r: r}
	cloud := &fakeCloud{r: r}
	sum, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, saves, cloud, baseOpts(r))
	if err != nil {
		t.Fatal(err)
	}
	if sum.Passes != 2 {
		t.Errorf("Passes = %d, want 2", sum.Passes)
	}
	got := strings.Join(r.events, "\n")

	// The invariant order: recover leftover -> cloud off -> install curated ->
	// (passes) -> restore user saves -> cloud on. Restore MUST precede cloud-on
	// so the user's real saves are back before Steam Cloud can re-sync.
	mustOrder(t, r.events,
		"recover", "cloud-disable", "install:cache/spider-benchmark",
		"restore", "cloud-enable")

	// A pass runs the pre-capture steps, holds, runs teardown, quits, then
	// slices+imports. The split happens at the capture step.
	if !strings.Contains(got, "hold") || !strings.Contains(got, "slice:raw.csv") || !strings.Contains(got, "onpass:sliced.csv") {
		t.Errorf("pass mechanics missing:\n%s", got)
	}
}

// THE INVIOLABLE RULE, failure edition: if the route/capture blows up, the
// user's saves are STILL restored and cloud STILL re-enabled.
func TestFixedRouteRestoresOnPassFailure(t *testing.T) {
	r := &rec{}
	o := baseOpts(r)
	o.Hold = func(d Driver, c route.Capture) (time.Time, time.Time, error) {
		r.log("hold")
		return time.Time{}, time.Time{}, errors.New("camera stuck")
	}
	sum, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, &fakeSaves{r: r}, &fakeCloud{r: r}, o)
	if err != nil {
		t.Fatalf("a per-pass failure is recorded, not returned: %v", err)
	}
	if sum.Passes != 0 {
		t.Errorf("Passes = %d, want 0 (all failed)", sum.Passes)
	}
	if len(sum.Failures) == 0 {
		t.Error("expected recorded failures")
	}
	// Despite every pass failing, the swap is unwound and cloud restored.
	mustOrder(t, r.events, "install:cache/spider-benchmark", "restore", "cloud-enable")
}

// THE INVIOLABLE RULE, cloud edition: if Steam Cloud cannot be guarded, ABORT
// before installing our save — installing it would sync over the user's real
// saves on every device.
func TestFixedRouteAbortsWhenCloudCannotBeGuarded(t *testing.T) {
	r := &rec{}
	cloud := &fakeCloud{r: r, disableErr: errors.New("cloud locked")}
	_, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, &fakeSaves{r: r}, cloud, baseOpts(r))
	if err == nil {
		t.Fatal("must return an error when cloud cannot be guarded")
	}
	joined := strings.Join(r.events, ",")
	if strings.Contains(joined, "install:") {
		t.Errorf("must NEVER install the curated save when cloud is unguarded; events: %s", joined)
	}
	if !strings.Contains(joined, "cloud-enable") {
		t.Error("cloud-enable should still run to leave cloud as we found it")
	}
}

// If the curated save fails to install, no passes run and cloud is re-enabled.
func TestFixedRouteInstallFailureIsClean(t *testing.T) {
	r := &rec{}
	saves := &fakeSaves{r: r, installErr: errors.New("disk full")}
	_, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, saves, &fakeCloud{r: r}, baseOpts(r))
	if err == nil {
		t.Fatal("install failure must be returned")
	}
	mustOrder(t, r.events, "cloud-disable", "install:cache/spider-benchmark", "restore", "cloud-enable")
	if strings.Contains(strings.Join(r.events, ","), "launch") {
		t.Error("no pass should launch after a failed install")
	}
}

// A route with no capture step is a config error caught before anything runs.
func TestFixedRouteRejectsRouteWithoutCapture(t *testing.T) {
	r := &rec{}
	p := plan()
	p.Route = route.Route{Name: "bad", Steps: []route.Step{{Token: "wait:1"}, {Token: "btn:a"}}}
	_, err := ExecuteFixedRoute(p, &recDriver{r: r}, &fakeSaves{r: r}, &fakeCloud{r: r}, baseOpts(r))
	if err == nil {
		t.Fatal("a fixed route with no capture step must error before launching")
	}
	if len(r.events) != 0 {
		t.Errorf("nothing should run for an invalid route; got %v", r.events)
	}
}

// TestFixedExecOptionsCarriesModalsAndCheckpoints is the pure unit test for
// Finding 2's plumbing fix, mirroring TestBenchRunOptionsCarriesModals in
// executor_test.go: fixedExecOptions must not drop the Modals/Checkpoints a
// caller wired into FixedOptions. Before the fix it unconditionally returned
// ExecOptions{}, so this would have failed.
func TestFixedExecOptionsCarriesModalsAndCheckpoints(t *testing.T) {
	sigs := map[string]screendetect.Signature{"cd": {Name: "cd", Dismiss: "btn:a"}}
	cps := map[string]screendetect.Signature{"rooftop": {Name: "rooftop"}}
	eo := fixedExecOptions(FixedOptions{Modals: sigs, Checkpoints: cps})
	if eo.Modals["cd"].Dismiss != "btn:a" {
		t.Fatalf("fixedExecOptions dropped Modals; got %+v", eo.Modals)
	}
	if eo.Checkpoints["rooftop"].Name != "rooftop" {
		t.Fatalf("fixedExecOptions dropped Checkpoints; got %+v", eo.Checkpoints)
	}
}

// TestFixedRouteCarriesCheckpointsToRunner proves the fix end to end through
// ExecuteFixedRoute: a non-nil FixedOptions.Checkpoints (what
// cmd/rigbench/fixedroute_cmd.go now builds from the recipe's declared
// checkpoints, mirroring gamerun_cmd.go's buildCheckpointSignatures) actually
// reaches the RunOptions passed to BOTH the pre-capture and teardown route
// runs — not just one — so an expect:<name> step anywhere in a fixed_route
// resolves instead of hard-failing with "no signature named". Before the fix,
// fixedExecOptions() always returned ExecOptions{}, so Checkpoints/Modals
// were nil here regardless of what the recipe declared.
func TestFixedRouteCarriesCheckpointsToRunner(t *testing.T) {
	r := &rec{}
	o := baseOpts(r)
	o.Passes = 1 // one pass -> exactly one pre-capture call, one teardown call
	wantCheckpoints := map[string]screendetect.Signature{"rooftop": {Name: "rooftop"}}
	wantModals := map[string]screendetect.Signature{"popup": {Name: "popup"}}
	o.Checkpoints = wantCheckpoints
	o.Modals = wantModals
	var seen []RunOptions
	o.Runner = func(d Driver, rt route.Route, ro RunOptions) error {
		seen = append(seen, ro)
		return nil
	}
	if _, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, &fakeSaves{r: r}, &fakeCloud{r: r}, o); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 {
		t.Fatalf("want 2 Runner calls (pre-capture + teardown), got %d", len(seen))
	}
	for i, ro := range seen {
		if ro.Checkpoints == nil || ro.Checkpoints["rooftop"].Name != "rooftop" {
			t.Errorf("call %d: Checkpoints not carried through; got %+v", i, ro.Checkpoints)
		}
		if ro.Modals == nil || ro.Modals["popup"].Name != "popup" {
			t.Errorf("call %d: Modals not carried through; got %+v", i, ro.Modals)
		}
	}
}

// mustOrder asserts that the named events appear in `events` in the given
// relative order (other events may be interleaved).
func mustOrder(t *testing.T, events []string, want ...string) {
	t.Helper()
	i := 0
	for _, e := range events {
		if i < len(want) && e == want[i] {
			i++
		}
	}
	if i != len(want) {
		t.Errorf("events not in required order.\nwant subsequence: %v\ngot: %v", want, events)
	}
}

// SkipSaveSwap (additive/cloud-heavy mode): the loop must NOT touch the save dir
// or cloud at all — no recover/install/restore/cloud calls — just run the passes.
func TestFixedRouteSkipSaveSwapTouchesNoSaves(t *testing.T) {
	r := &rec{}
	o := baseOpts(r)
	o.SkipSaveSwap = true
	o.VerifyIsolation = func() error { r.log("verify"); return nil } // must NOT be called either
	saves := &fakeSaves{r: r}
	cloud := &fakeCloud{r: r}
	sum, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, saves, cloud, o)
	if err != nil {
		t.Fatal(err)
	}
	if sum.Passes != 2 {
		t.Errorf("Passes = %d, want 2", sum.Passes)
	}
	for _, forbidden := range []string{"recover", "install:", "restore", "cloud-disable", "cloud-enable", "verify"} {
		for _, e := range r.events {
			if strings.HasPrefix(e, forbidden) || e == forbidden {
				t.Errorf("SkipSaveSwap must not do %q, but events were %v", forbidden, r.events)
			}
		}
	}
	// but it DOES run the passes (launch/hold/onpass)
	if !strings.Contains(strings.Join(r.events, ","), "launch") {
		t.Error("SkipSaveSwap should still run the passes")
	}
}

// TestFixedRouteEmitsStatusEventsInOrder proves ExecuteFixedRoute writes its
// own distinctive stage boundaries to a wired-in Status - notably the
// save-swap and Steam Cloud guard, since (per the ruling that added this
// coverage) that is where a fixed_route run most often stops - alongside the
// per-pass boundaries shared with the other two executors. It reuses
// baseOpts/plan's 2-pass happy path from TestFixedRouteHappyPathOrdering so
// the two invariant-order checks (rec events vs. status events) are directly
// comparable.
//
// pass_imported/bundle_sealed are emitted by OnPass here, not by the executor:
// they carry the sealed bundle's run id and hash, which only the cmd-layer
// closure holds (see cmd/rigbench.emitBundleEvents). This fake OnPass mirrors
// that closure so the ordering assertion below still covers where in the pass
// those two land relative to the executor's own boundaries.
func TestFixedRouteEmitsStatusEventsInOrder(t *testing.T) {
	r := &rec{}
	statusPath := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(statusPath, "run-fixedroute-1")
	o := baseOpts(r)
	o.Status = sw
	o.OnPass = func(pass int, sliced string) error {
		r.log("onpass:" + sliced)
		sw.Emit("pass_imported", "import-dev-plat-spider-p1-abc123def456")
		sw.Emit("bundle_sealed", "0123456789abcdef")
		return nil
	}
	sum, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, &fakeSaves{r: r}, &fakeCloud{r: r}, o)
	if err != nil {
		t.Fatal(err)
	}
	if sum.Passes != 2 {
		t.Fatalf("Passes = %d, want 2", sum.Passes)
	}

	s := readStatus(t, statusPath)
	kinds := eventKinds(s)

	// The save-swap/cloud-guard events bracket the passes: cloud disabled and
	// the curated save installed BEFORE any pass, restore/cloud-enable AFTER
	// all passes (the deferred cleanup, which is why they still appear even
	// though they run via defer rather than inline).
	mustOrder(t, kinds,
		"cloud_guard_disabled", "save_installed",
		"pass_started", "launch", "capture_window", "pass_imported", "bundle_sealed",
		"pass_started", "launch", "capture_window", "pass_imported", "bundle_sealed",
		"save_restored", "cloud_guard_enabled")

	// Per-pass events fire exactly once per pass (2 passes here), not batched.
	for _, kind := range []string{"pass_started", "launch", "capture_window", "pass_imported", "bundle_sealed"} {
		n := 0
		for _, k := range kinds {
			if k == kind {
				n++
			}
		}
		if n != 2 {
			t.Errorf("event %q fired %d times, want 2 (once per pass); events: %v", kind, n, kinds)
		}
	}
	// ExecuteFixedRoute itself never calls Finish - that is the cmd layer's
	// job (fixedroute_cmd.go), mirroring the menu-nav/standalone paths - so
	// Terminal must still be false here.
	if s.Terminal {
		t.Error("Terminal = true, but ExecuteFixedRoute never calls Finish itself")
	}
}

// hasEvent reports whether kind appears in the read-back status events, and
// returns the first matching event's Detail.
func hasEvent(kinds []Event, kind string) (string, bool) {
	for _, e := range kinds {
		if e.Kind == kind {
			return e.Detail, true
		}
	}
	return "", false
}

// TestFixedRouteRestoreFailureIsNotClaimedAsRestored is the regression guard
// for the review finding that the deferred cleanup ASSERTED "save_restored"
// unconditionally, even when Restore() had just failed. That is the single most
// consequential false claim this file can make: a failed restore leaves the
// user's real saves displaced by the curated benchmark save, and the status
// file - the only channel a detached client reads - said the swap had been
// unwound.
//
// The ignored error is deliberately still ignored (ExecuteFixedRoute must
// return nil and the passes must still count); only the claim changes.
func TestFixedRouteRestoreFailureIsNotClaimedAsRestored(t *testing.T) {
	r := &rec{}
	statusPath := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(statusPath, "run-restore-fail")
	o := baseOpts(r)
	o.Status = sw
	saves := &fakeSaves{r: r, restoreErr: errors.New("save dir is read-only")}
	sum, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, saves, &fakeCloud{r: r}, o)
	// Control flow is unchanged by design: a cleanup failure is reported, not
	// returned. If this ever starts erroring, the fix went too far.
	if err != nil {
		t.Fatalf("ExecuteFixedRoute() = %v; a Restore failure must NOT become the run's error", err)
	}
	if sum.Passes != 2 {
		t.Fatalf("Passes = %d, want 2 (the passes themselves succeeded)", sum.Passes)
	}

	s := readStatus(t, statusPath)
	if _, ok := hasEvent(s.Events, "save_restored"); ok {
		t.Error("save_restored was emitted even though Restore() failed - the status file " +
			"claims the user's saves are back when they may not be")
	}
	detail, ok := hasEvent(s.Events, "save_restore_failed")
	if !ok {
		t.Fatalf("no save_restore_failed event; events: %v", eventKinds(s))
	}
	if !strings.Contains(detail, "read-only") {
		t.Errorf("save_restore_failed Detail = %q, want the underlying error text", detail)
	}
}

// TestFixedRouteCloudEnableFailureIsNotClaimedAsEnabled is the same guard for
// the cloud half of the cleanup. This file's CloudGuard doc calls the guard
// NON-NEGOTIABLE because a mishandled cloud state can overwrite the user's real
// saves on every device; "cloud_guard_enabled" when Enable() failed tells the
// operator the machine was left as found when it was not.
func TestFixedRouteCloudEnableFailureIsNotClaimedAsEnabled(t *testing.T) {
	r := &rec{}
	statusPath := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(statusPath, "run-cloud-enable-fail")
	o := baseOpts(r)
	o.Status = sw
	cloud := &fakeCloud{r: r, enableErr: errors.New("steam client not responding")}
	sum, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, &fakeSaves{r: r}, cloud, o)
	if err != nil {
		t.Fatalf("ExecuteFixedRoute() = %v; an Enable failure must NOT become the run's error", err)
	}
	if sum.Passes != 2 {
		t.Fatalf("Passes = %d, want 2 (the passes themselves succeeded)", sum.Passes)
	}

	s := readStatus(t, statusPath)
	if _, ok := hasEvent(s.Events, "cloud_guard_enabled"); ok {
		t.Error("cloud_guard_enabled was emitted even though Enable() failed - the status file " +
			"claims Steam Cloud was put back when it may still be disabled")
	}
	detail, ok := hasEvent(s.Events, "cloud_guard_enable_failed")
	if !ok {
		t.Fatalf("no cloud_guard_enable_failed event; events: %v", eventKinds(s))
	}
	if !strings.Contains(detail, "not responding") {
		t.Errorf("cloud_guard_enable_failed Detail = %q, want the underlying error text", detail)
	}
}

// TestFixedRouteDoesNotEmitBundleEventsItself pins the ownership half of the
// bundle-identity fix: pass_imported/bundle_sealed must come from OnPass (the
// cmd layer, which holds the sealed bundle's run id and hash), never from this
// executor, which knows only a pass number. Before the fix this loop emitted
// both with the detail "pass 1" - a string that correlates with nothing on
// disk, in a project whose rule is "no number without a bundle hash".
func TestFixedRouteDoesNotEmitBundleEventsItself(t *testing.T) {
	r := &rec{}
	statusPath := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(statusPath, "run-no-bundle-events")
	o := baseOpts(r)
	o.Status = sw
	// OnPass deliberately emits nothing, standing in for a caller that wires no
	// bundle events: the executor must then produce none either.
	if _, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, &fakeSaves{r: r}, &fakeCloud{r: r}, o); err != nil {
		t.Fatal(err)
	}
	s := readStatus(t, statusPath)
	for _, kind := range []string{"pass_imported", "bundle_sealed"} {
		if _, ok := hasEvent(s.Events, kind); ok {
			t.Errorf("ExecuteFixedRoute emitted %q itself; only OnPass may, because only it "+
				"knows the sealed bundle's hash. Events: %v", kind, eventKinds(s))
		}
	}
}

// TestFixedRouteAbortEmitsNoCloudGuardEvent proves that when Steam Cloud
// cannot be guarded (the abort path - see TestFixedRouteAbortsWhenCloudCannotBeGuarded),
// "cloud_guard_disabled" never fires: that event means the guard actually
// succeeded, and firing it on a path that aborted BECAUSE the guard failed
// would be a false signal to a reattaching client.
func TestFixedRouteAbortEmitsNoCloudGuardEvent(t *testing.T) {
	r := &rec{}
	statusPath := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(statusPath, "run-fixedroute-abort")
	o := baseOpts(r)
	o.Status = sw
	cloud := &fakeCloud{r: r, disableErr: errors.New("cloud locked")}
	_, err := ExecuteFixedRoute(plan(), &recDriver{r: r}, &fakeSaves{r: r}, cloud, o)
	if err == nil {
		t.Fatal("must return an error when cloud cannot be guarded")
	}

	// Disable failed before any Emit was ever reached, so nothing was written
	// to the status file at all - status.go's NewStatusWriter doc: "Nothing
	// is written until the first Emit."
	if _, statErr := os.Stat(statusPath); statErr == nil {
		t.Fatal("expected no status file (no Emit ever succeeded before the abort), but one was written")
	}
}
