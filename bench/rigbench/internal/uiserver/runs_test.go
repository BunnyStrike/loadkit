package uiserver

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/bundle"
	"github.com/bunnystrike/rigbench/internal/metrics"
	"github.com/bunnystrike/rigbench/internal/store"
)

// seedQuarantineDir writes one exclusion entry file into a fresh directory
// and returns it, suitable for Config.QuarantineDir. The shape matches what
// internal/quarantine's loadEntry requires: hash, reason, recorded and by
// are all mandatory fields (see quarantine.go's Entry comment - "an
// anonymous, unexplained exclusion is not reviewable"), and the file must be
// named "<hash>.yaml" or Load refuses it as a copy-paste-drift guard.
func seedQuarantineDir(t *testing.T, hash, reason string) string {
	t.Helper()
	dir := t.TempDir()
	content := fmt.Sprintf("hash: %s\nreason: %q\nrecorded: \"2026-08-08\"\nby: test\n", hash, reason)
	if err := os.WriteFile(filepath.Join(dir, hash+".yaml"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func seedStore(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.RecordRun(bundle.Manifest{
		RunID: "run-1", DeviceID: "devA", PlatformID: "platA", Workload: "alien-isolation",
		// A real BundleHash is a sha256 hex digest (see bundle.Manifest's
		// comment), i.e. always well over the 12 hex characters a UI shows as
		// its short form (see ProvenanceBadge). "abc123" was a 6-character
		// stand-in left over from before that short form existed anywhere in
		// the UI; it is long enough now so the short-form rendering this seed
		// feeds (both the /api/runs golden fixture and Results.test.tsx) is
		// exercised against something that actually looks like a hash prefix.
		//
		// The devA passes are AGGREGATE-ONLY (alien-isolation's benchmark
		// reports a run-level average, not per-frame times), which is what
		// their zero FPS1PercentLow has always meant: zero-filled, not
		// measured. Saying so on the seed puts `aggregate: true` rows in the
		// golden /api/runs fixture, so Results.test.tsx gates the "n/a"
		// rendering against real handler output; the capped devB run below
		// stays non-aggregate, so the fixture holds both kinds.
		Pass: 1, BundleHash: "abc123def456", CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
	}, metrics.Metrics{FrameCount: 5, FPSAvg: 166.778, FPS1PercentLow: 0, Aggregate: true}); err != nil {
		t.Fatal(err)
	}
	// Passes 2 and 3, so devA/platA/alien-isolation clears BOTH pass floors:
	// score.minPasses (2, unconfigurable) and the seeded plan's `passes: 3`
	// (see seedPlanDir). One pass used to be enough here, and the golden
	// /api/score fixture this seed emits therefore carried valid: true with
	// n_passes: 1 - a consistency figure with nothing to be consistent with,
	// which is what the pass floor was added to reject. Once the floor
	// landed, the same seed produced valid: false and rig_index: 0, leaving
	// the console suite with no fixture of a workload that actually scored:
	// the "eligible" rendering and the headline number could only be tested
	// against a hand-edited body. Three passes is the smallest seed that
	// satisfies the floor the tool now enforces.
	//
	// The metrics are IDENTICAL across the three, so spread() is exactly 0
	// and the aggregate cannot fail the variance band for an incidental
	// reason - this seed's job is to be a clean scored workload, and every
	// gate it trips should be one a test deliberately arranged.
	for _, p := range []struct {
		pass int
		id   string
		hash string
	}{
		{2, "run-1b", "bcd234efa567"},
		{3, "run-1c", "cde345fab678"},
	} {
		if err := st.RecordRun(bundle.Manifest{
			RunID: p.id, DeviceID: "devA", PlatformID: "platA", Workload: "alien-isolation",
			Pass: p.pass, BundleHash: p.hash, CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
		}, metrics.Metrics{FrameCount: 5, FPSAvg: 166.778, FPS1PercentLow: 0, Aggregate: true}); err != nil {
			t.Fatal(err)
		}
	}
	// A further, FRAME-CAPPED run. This exists so the golden /api/runs fixture
	// (web/src/api/fixtures/runs.json, emitted by parity_test.go from this
	// exact seed) actually contains a run with frame_cap_hz set. Without one,
	// omitempty dropped the field from every fixture row and the console's
	// frame-cap badge - which the spec names as an honesty rule, "frame-cap
	// prominent, not buried" - had ZERO test coverage: deleting the badge's
	// JSX outright left the whole vitest suite green. A rule with no gate is a
	// preference, and this is the gate.
	//
	// It is deliberately on a DIFFERENT device+platform (devB/platB) than the
	// scored one. Every /api/score fixture and test queries devA/platA, and
	// store.SelectRuns keys on device+platform+workload before it ever looks
	// at settings, so this run can never fold into that profile's aggregate -
	// the frame-cap coverage is added without perturbing a single scored
	// number.
	capped := 60.0
	if err := st.RecordRun(bundle.Manifest{
		RunID: "run-2", DeviceID: "devB", PlatformID: "platB", Workload: "alien-isolation",
		Pass: 1, BundleHash: "def789abc012", CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
	}, metrics.Metrics{FrameCount: 5, FPSAvg: 59.94, FPS1PercentLow: 58.1, FrameCapHz: &capped}); err != nil {
		t.Fatal(err)
	}
	return p
}

// seedPlanDir writes a tier0.yaml plan (the same default name and shape
// `rigbench score` and this handler both fall back to) into a fresh temp
// directory and returns the directory, suitable for Config.PlanDir.
func seedPlanDir(t *testing.T, workloads []string, maxSpreadPct float64) string {
	t.Helper()
	dir := t.TempDir()
	content := fmt.Sprintf("name: tier0\npasses: 3\nmax_spread_pct: %v\nworkloads: [%s]\n",
		maxSpreadPct, strings.Join(workloads, ", "))
	if err := os.WriteFile(filepath.Join(dir, "tier0.yaml"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// The project's core rule is "no number without a bundle hash". This is that
// rule enforced at the API boundary: if a response can carry fps without the
// hash and the capture source beside it, a UI can render an unevidenced number.
func TestRunsAlwaysCarryEvidenceAlongsideNumbers(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/runs", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var got []RunSummary
	decodeJSON(t, rec, &got)
	if len(got) != 4 {
		t.Fatalf("runs = %d, want 4 (the seed records three uncapped devA passes and one frame-capped devB run)", len(got))
	}
	// Asserted over EVERY row, not just the first: the rule is that no run in
	// this response can carry a number without its evidence, so a seed that
	// grows a row must not be able to smuggle an unevidenced one past this.
	for _, r := range got {
		if r.FPSAvg == 0 {
			t.Fatalf("run %s: FPSAvg is zero; the fixture recorded a real number", r.RunID)
		}
		if r.BundleHash == "" {
			t.Fatalf("run %s: BundleHash is empty next to a non-zero FPSAvg - this is exactly the unevidenced number the project forbids", r.RunID)
		}
		if r.CaptureSource == "" {
			t.Fatalf("run %s: CaptureSource is empty; a UI cannot label provenance honestly without it", r.RunID)
		}
	}
}

// profile.Build refuses an unanchored score. The API must surface that refusal
// as an actionable 400, not a 500 and not a fabricated zero.
func TestScoreWithoutBaselineIsRefused(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/score?device=devA&platform=platA", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 - a score without a named baseline is meaningless", rec.Code)
	}
	var body map[string]string
	decodeJSON(t, rec, &body)
	if body["error"] == "" {
		t.Fatal("refusal carried no message; the UI renders this text directly")
	}
}

func TestScoreReportsItsModelVersion(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t), PlanDir: seedPlanDir(t, []string{"alien-isolation"}, 5)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	decodeJSON(t, rec, &body)
	// The profile is now NESTED under "profile" rather than flattened into the
	// response, so the document a client treats as a profile is exactly the one
	// schema/v1/profile.schema.json describes (that schema is
	// additionalProperties:false, so the old flattened shape - which added a
	// "workloads" key alongside the profile's own - could never satisfy it).
	prof, _ := body["profile"].(map[string]any)
	if prof == nil {
		t.Fatalf("response has no nested \"profile\" object: %s", rec.Body.String())
	}
	if prof["score_model"] == "" || prof["score_model"] == nil {
		t.Fatal("score_model missing; scores from different model versions are NEVER comparable, so the UI must be able to show it")
	}
	if _, ok := body["score_model"]; ok {
		t.Fatal("profile fields are still flattened into the envelope; the profile document must be nested so it stays schema-clean")
	}
}

// `rigbench score` validates a profile against the published schema before it
// will print it, on the stated grounds that "a profile that does not satisfy
// the published contract must never leave the tool, even to a terminal". This
// endpoint is a far wider door than a terminal, and before the original fix
// it had no such check at all - so the API was the LENIENT way out of the
// tool.
//
// The fixture here used to be a run whose metrics carried multi_regime:
// score.Aggregate serialized that as "multi_regime", and the profile
// schema's aggregate object (additionalProperties:false) didn't list it,
// so that data reliably failed validation. That schema gap was itself a bug
// (a Go struct field the schema didn't know about) and has since been
// closed by adding "multi_regime" to profile.schema.json - so multi_regime
// alone no longer fails validation, and this regression test needs its OWN
// source of invalidity rather than piggybacking on a bug that no longer
// exists. FrameCapHz: 0 is used instead: the schema requires
// frame_cap_hz > 0 (exclusiveMinimum: 0) precisely because a zero-Hz cap is
// not a real detected cap, so this is a genuine, independently-justified
// violation rather than another accidental gap this test happens to rely on.
func TestScoreRefusesToServeAProfileThatFailsItsOwnSchema(t *testing.T) {
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	zeroHz := 0.0
	if err := st.RecordRun(bundle.Manifest{
		RunID: "run-mr", DeviceID: "devA", PlatformID: "platA", Workload: "alien-isolation",
		Pass: 1, BundleHash: "abc123", CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
	}, metrics.Metrics{FrameCount: 5, FPSAvg: 166.778, FrameCapHz: &zeroHz}); err != nil {
		t.Fatal(err)
	}
	st.Close()

	srv := New(Config{StorePath: p, PlanDir: seedPlanDir(t, []string{"alien-isolation"}, 5)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 - a profile that fails the published schema must be refused, not served: %s",
			rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "rig_index") {
		t.Fatalf("the refusal still carried a score: %s", rec.Body.String())
	}
	var body map[string]string
	decodeJSON(t, rec, &body)
	if strings.ContainsAny(body["error"], `/\`) {
		t.Fatalf("refusal = %q contains a path separator", body["error"])
	}
}

// Every 500 in this package must be composed by this package, never built from
// an underlying error - see logAndRefuse in server.go. All four of these leaked
// an absolute path before the fix, and /api/devices leaked the operator's home
// directory and username specifically, since DevicesPath is always absolute.
//
// The assertion is deliberately blunt: no path separator anywhere in the
// message, and none of the configured directory values. A message that needs a
// separator to be actionable is a message that is naming a path.
func TestInternalErrorsNeverDiscloseAPath(t *testing.T) {
	// Each fixture makes exactly one dependency fail in a way whose underlying
	// error is known to embed the path.
	root := t.TempDir()

	devicesDir := filepath.Join(root, "devices.json") // a DIRECTORY where a file is expected
	if err := os.Mkdir(devicesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	recipeDir := filepath.Join(root, "recipes")
	if err := os.Mkdir(recipeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// gamerecipe.Load rejects a recipe with no platforms, naming the file.
	if err := os.WriteFile(filepath.Join(recipeDir, "bad.yaml"),
		[]byte("id: bad\nappid: \"1\"\npasses: 3\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	routeDir := filepath.Join(root, "routes")
	if err := os.Mkdir(routeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(routeDir, "bad.route.yaml"),
		[]byte("steps:\n  - btn:b\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	planDir := filepath.Join(root, "plans-not-a-dir") // a FILE where a directory is expected
	if err := os.WriteFile(planDir, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	storePath := filepath.Join(root, "index-is-a-dir.sqlite") // sqlite cannot open a directory
	if err := os.Mkdir(storePath, 0o755); err != nil {
		t.Fatal(err)
	}

	cfg := Config{
		DevicesPath: devicesDir, RecipeDir: recipeDir, RouteDir: routeDir,
		PlanDir: planDir, StorePath: storePath,
	}
	srv := New(cfg)

	// /api/score needs a LOADABLE plan to get as far as opening the store (a
	// broken plan is refused earlier, with a 400 whose path-free wording is
	// already pinned by TestScoreRefusesWhenPlanCannotBeLoaded), so it runs
	// against the same broken store with a good plan dir.
	scoreCfg := cfg
	scoreCfg.PlanDir = seedPlanDir(t, []string{"alien-isolation"}, 5)
	scoreSrv := New(scoreCfg)

	for _, target := range []string{
		"/api/devices",
		"/api/games",
		"/api/plans",
		"/api/routes",
		"/api/runs",
		"/api/runs/run-1",
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA",
	} {
		t.Run(target, func(t *testing.T) {
			h := srv.Handler()
			if strings.HasPrefix(target, "/api/score") {
				h = scoreSrv.Handler()
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, localRequest(http.MethodGet, target, nil))
			if rec.Code != http.StatusInternalServerError {
				t.Fatalf("status = %d, want 500 - this fixture is supposed to make the dependency fail: %s",
					rec.Code, rec.Body.String())
			}
			var body map[string]string
			decodeJSON(t, rec, &body)
			msg := body["error"]
			if msg == "" {
				t.Fatal("500 carried no message; the UI renders this text directly")
			}
			if strings.ContainsAny(msg, `/\`) {
				t.Fatalf("error = %q contains a path separator; it must be composed by this package, never from err.Error()", msg)
			}
			for _, secret := range []string{root, devicesDir, recipeDir, routeDir, planDir, storePath, scoreCfg.PlanDir} {
				if strings.Contains(msg, secret) {
					t.Fatalf("error = %q discloses a configured path (%q)", msg, secret)
				}
			}
		})
	}
}

// Finding 1 (fix round 1, Critical): an unparseable max_spread_pct must
// refuse rather than silently keep the plan's default. Aggregate.Valid
// (internal/score) is computed FROM this threshold, so silently defaulting it
// changes whether a workload's runs count toward the score at all - a wrong
// number standing in for a rejected request is exactly the "fail toward a
// number" failure mode this project forbids.
func TestScoreRejectsUnparseableMaxSpreadPct(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t), PlanDir: seedPlanDir(t, []string{"alien-isolation"}, 5)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA&max_spread_pct=not-a-number", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 - an unparseable max_spread_pct must refuse, not silently default", rec.Code)
	}
	var body map[string]string
	decodeJSON(t, rec, &body)
	if body["error"] == "" {
		t.Fatal("refusal carried no message; the UI renders this text directly")
	}
}

// Finding 2 (fix round 1, Important): the workload set is a deliberate,
// versioned artifact - a plan file - not whatever happens to be indexed at
// request time. When the caller doesn't name an explicit ?workload=, the
// plan's list (defaulting to tier0.yaml, mirroring the CLI) is what gets
// scored, and it comes back in the response so a client can see exactly what
// was measured.
func TestScoreUsesPlanWorkloadsWhenNoneGiven(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t), PlanDir: seedPlanDir(t, []string{"alien-isolation"}, 5)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	decodeJSON(t, rec, &body)
	got, _ := body["workloads"].([]any)
	if len(got) != 1 || got[0] != "alien-isolation" {
		t.Fatalf("workloads = %v, want [alien-isolation] straight from the plan", body["workloads"])
	}
}

// An explicit ?workload= still wins over the plan for an ad hoc question, and
// the echoed workload list must reflect what was actually scored - the
// override, not the plan's list underneath it.
func TestScoreExplicitWorkloadOverridesPlanAndIsEchoed(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t), PlanDir: seedPlanDir(t, []string{"some-other-workload"}, 5)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA&workload=alien-isolation", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	decodeJSON(t, rec, &body)
	got, _ := body["workloads"].([]any)
	if len(got) != 1 || got[0] != "alien-isolation" {
		t.Fatalf("workloads = %v, want the explicit override [alien-isolation], not the plan's [some-other-workload]", body["workloads"])
	}
}

// A plan that fails to load (missing file here; equally a bad path or invalid
// YAML) must refuse with an actionable 400 naming the plan, not a
// filesystem path. Falling back to scanning the store for whatever workloads
// happen to be indexed would reintroduce the non-reproducible behavior this
// handler was fixed to avoid.
//
// Fix round 3: this test originally only asserted the body CONTAINS
// "tier0.yaml", which is exactly why the round-2 fix's residual path leak
// slipped through - plan.Load's own error re-embeds the resolved absolute
// path, and "tier0.yaml" is a substring of that path too. It now also asserts
// the ABSENCE of the resolved plan directory and of any path separator, so a
// regression that starts leaking err.Error() again fails this test.
func TestScoreRefusesWhenPlanCannotBeLoaded(t *testing.T) {
	planDir := t.TempDir() // no tier0.yaml in here
	srv := New(Config{StorePath: seedStore(t), PlanDir: planDir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 - a missing plan must refuse, not silently fall back to the store", rec.Code)
	}
	var body map[string]string
	decodeJSON(t, rec, &body)
	if body["error"] == "" || !strings.Contains(body["error"], "tier0.yaml") {
		t.Fatalf("refusal = %q, want it to name the plan", body["error"])
	}
	if strings.Contains(body["error"], planDir) {
		t.Fatalf("refusal = %q, leaks the resolved plan directory %q - the client must only see the plan name it supplied", body["error"], planDir)
	}
	if strings.ContainsAny(body["error"], `/\`) {
		t.Fatalf("refusal = %q, contains a path separator - it must be built from the plan name alone, never plan.Load's own error text", body["error"])
	}
}

// A plan file that EXISTS but fails to parse (as opposed to simply missing)
// exercises the other branch of plan.Load's errors - its own
// fmt.Errorf("plan %s: ...", path) wrapping, rather than a *PathError from
// os.ReadFile. Both must be scrubbed of the filesystem path the same way.
func TestScoreRefusesWhenPlanIsSyntacticallyInvalid(t *testing.T) {
	planDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(planDir, "tier0.yaml"), []byte("not: [valid, yaml: at all"), 0o644); err != nil {
		t.Fatal(err)
	}
	srv := New(Config{StorePath: seedStore(t), PlanDir: planDir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 - an unparseable plan must refuse", rec.Code)
	}
	var body map[string]string
	decodeJSON(t, rec, &body)
	if body["error"] == "" || !strings.Contains(body["error"], "tier0.yaml") {
		t.Fatalf("refusal = %q, want it to name the plan", body["error"])
	}
	if strings.Contains(body["error"], planDir) || strings.ContainsAny(body["error"], `/\`) {
		t.Fatalf("refusal = %q, leaks a filesystem path for an invalid-YAML plan, not just a missing one", body["error"])
	}
}

// Fix round 2 (Medium, path traversal): this server binds loopback with NO
// authentication, so any page open in the operator's browser can reach it -
// the standard threat model for unauthenticated localhost services. Before
// this fix, ?plan= went straight into filepath.Join(PlanDir, planName), so
// "../../../../wherever.yaml" would escape PlanDir; because the resolved
// workload list is echoed back in the response, that let an arbitrary caller
// read the contents of any YAML file on disk that happens to define a
// `workloads:` key. planName must be a bare file name, never a path.
func TestScoreRejectsPathTraversalInPlanName(t *testing.T) {
	planDir := seedPlanDir(t, []string{"alien-isolation"}, 5)
	// Plant a decoy file outside planDir that a traversal could reach, so
	// this test would fail (200 with its "workloads" leaked) if the
	// validation regressed, rather than merely happening not to find a file.
	outside := filepath.Join(filepath.Dir(planDir), "secret.yaml")
	if err := os.WriteFile(outside, []byte("name: secret\npasses: 1\nworkloads: [leaked]\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	cases := []string{
		"../secret.yaml",
		"..\\secret.yaml",
		"../../../../etc/passwd",
	}
	for _, planName := range cases {
		t.Run(planName, func(t *testing.T) {
			srv := New(Config{StorePath: seedStore(t), PlanDir: planDir})
			rec := httptest.NewRecorder()
			req := localRequest(http.MethodGet,
				"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA&plan="+planName, nil)
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("plan=%q: status = %d, body = %s - want 400, a traversing plan name must never load or echo a file outside PlanDir",
					planName, rec.Code, rec.Body.String())
			}
			var body map[string]string
			decodeJSON(t, rec, &body)
			if !strings.Contains(body["error"], "invalid plan name") {
				t.Fatalf("plan=%q: error = %q, want the invalid-plan-name refusal, not a plan-load error", planName, body["error"])
			}
		})
	}
}

// A plan name naming a subdirectory (no ".." needed) must also be refused:
// PlanDir is meant to be flat, and nothing in this handler should invite a
// caller to address files by an arbitrary relative path underneath it.
func TestScoreRejectsNestedPlanName(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t), PlanDir: seedPlanDir(t, []string{"alien-isolation"}, 5)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA&plan=subdir/foo.yaml", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s - want 400", rec.Code, rec.Body.String())
	}
	var body map[string]string
	decodeJSON(t, rec, &body)
	if !strings.Contains(body["error"], "invalid plan name") {
		t.Fatalf("error = %q, want the invalid-plan-name refusal", body["error"])
	}
}

// seedTwoPopulationsUI seeds two comparable populations of the SAME
// device/platform/workload triple - 3 passes at 4K and 3 at 1440p for
// dev/plat/alien-isolation - reproducing at the API layer the exact split
// internal/store's seedCorpus uses to prove SelectRuns refuses ambiguity.
// A caller naming this workload with no settings constraint therefore hits
// the same refusal handleScore now has to turn into a 409; a caller whose
// plan pins resolution narrows to exactly one and gets served.
func seedTwoPopulationsUI(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	add := func(prefix, res string, n int) {
		for i := 0; i < n; i++ {
			if err := st.RecordRun(bundle.Manifest{
				RunID: fmt.Sprintf("%s-%d", prefix, i), DeviceID: "dev", PlatformID: "plat",
				Workload: "alien-isolation", Pass: i + 1,
				BundleHash:    fmt.Sprintf("%s%060d", prefix, i),
				CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
				Settings: map[string]string{"resolution": res},
			}, metrics.Metrics{FrameCount: 5, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
				t.Fatal(err)
			}
		}
	}
	add("4k", "3840x2160", 3)
	add("hd", "2560x1440", 3)
	return p
}

// Before this fix, an ambiguous workload made profile.Build's error fall
// through to the generic "profile.Build's remaining errors" 400 branch,
// which is wrong for the same reason the device-claimed refusal in
// launch.go is 409 rather than 400: the request is well-formed and the
// index is healthy, the caller just has not said which population they
// mean. The body must also NAME the candidates - a bare "ambiguous" with no
// detail gives the operator nothing to act on.
func TestScoreRefusesAmbiguousWorkloadWith409(t *testing.T) {
	srv := New(Config{
		StorePath: seedTwoPopulationsUI(t),
		PlanDir:   seedPlanDir(t, []string{"alien-isolation"}, 5),
	})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=dev&platform=plat&baseline=dev&baseline_platform=plat&workload=alien-isolation", nil))

	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{"3840x2160", "2560x1440", "populations"} {
		if !strings.Contains(body, want) {
			t.Errorf("body must name the candidates so the operator can pin one; missing %q:\n%s", want, body)
		}
	}
}

// seedUnambiguousDeviceAmbiguousBaselineUI is
// TestScoreRefusesAmbiguousBaselineWith409's fixture: device "dev"/"plat" has
// exactly ONE population of alien-isolation, while a genuinely different
// baseline device "ref"/"plat" has TWO. Unlike seedTwoPopulationsUI (used by
// TestScoreRefusesAmbiguousWorkloadWith409), the ambiguity here can only be
// reached through profile.Build's SECOND SelectRuns call - the baseline one
// - never the first.
func seedUnambiguousDeviceAmbiguousBaselineUI(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	add := func(dev, prefix, res string, n int) {
		for i := 0; i < n; i++ {
			if err := st.RecordRun(bundle.Manifest{
				RunID: fmt.Sprintf("%s-%s-%d", dev, prefix, i), DeviceID: dev, PlatformID: "plat",
				Workload: "alien-isolation", Pass: i + 1,
				BundleHash:    fmt.Sprintf("%s%062d", prefix, i),
				CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
				Settings: map[string]string{"resolution": res},
			}, metrics.Metrics{FrameCount: 5, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
				t.Fatal(err)
			}
		}
	}
	add("dev", "d4k", "3840x2160", 3)
	add("ref", "r4k", "3840x2160", 3)
	add("ref", "rhd", "2560x1440", 3)
	return p
}

// TestScoreRefusesAmbiguousBaselineWith409 is item 4's uiserver-level
// regression test: it drives handleScore with a --baseline that names a
// DIFFERENT, genuinely ambiguous device, so the AmbiguousPopulationError
// profile.Build returns is the wrapped one from the baseline SelectRuns call
// (profile.go), not the device-under-test one. It proves errors.As at
// runs.go:345 still matches *store.AmbiguousPopulationError through that
// wrap: if it stopped matching, this request would fall through to the
// plain 400 "profile.Build's remaining errors" branch instead of the 409
// this document (docs/pass-identity.md) promises for a well-formed request
// whose answer just isn't chosen yet.
func TestScoreRefusesAmbiguousBaselineWith409(t *testing.T) {
	srv := New(Config{
		StorePath: seedUnambiguousDeviceAmbiguousBaselineUI(t),
		PlanDir:   seedPlanDir(t, []string{"alien-isolation"}, 5),
	})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=dev&platform=plat&baseline=ref&baseline_platform=plat&workload=alien-isolation", nil))

	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{"3840x2160", "2560x1440", "populations"} {
		if !strings.Contains(body, want) {
			t.Errorf("body must name the candidates so the operator can pin one; missing %q:\n%s", want, body)
		}
	}
}

// A plan workload entry that pins the settings constraint (Task 6's
// plan.Workload.Settings) must narrow the same two-population corpus down to
// exactly one, and the served aggregate must reflect only that population's
// three passes - not all six.
func TestScoreServesTheConstrainedPopulation(t *testing.T) {
	planDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(planDir, "gaming-4k.yaml"), []byte(
		"name: gaming-4k\npasses: 3\nworkloads:\n  - id: alien-isolation\n    settings:\n      resolution: \"3840x2160\"\n"),
		0o644); err != nil {
		t.Fatal(err)
	}
	srv := New(Config{StorePath: seedTwoPopulationsUI(t), PlanDir: planDir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=dev&platform=plat&baseline=dev&baseline_platform=plat&plan=gaming-4k.yaml", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"n_passes":3`) {
		t.Errorf("want only the 3 matching passes:\n%s", rec.Body.String())
	}
}

// The ordinary default path (no ?plan= at all) must keep working after the
// validation was added - the check must reject traversal without rejecting
// the plain default name it substitutes.
func TestScoreDefaultPlanStillWorksAfterTraversalFix(t *testing.T) {
	srv := New(Config{StorePath: seedStore(t), PlanDir: seedPlanDir(t, []string{"alien-isolation"}, 5)})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s - the default plan path must still work", rec.Code, rec.Body.String())
	}
}

// "Frame-cap prominent, not buried" is one of the project's honesty rules. A
// run pinned to the display's refresh rate is not measuring the hardware, so
// the list endpoint - not just the detail view - has to carry the flag, or a
// UI cannot surface it at a glance.
func TestRunsCarryFrameCapSoTheUICanSurfaceIt(t *testing.T) {
	capped := 60.0
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.RecordRun(bundle.Manifest{
		RunID: "run-capped", DeviceID: "d", PlatformID: "p", Workload: "w", Pass: 1,
		BundleHash: "h", CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
	}, metrics.Metrics{FrameCount: 10, FPSAvg: 60, FPS1PercentLow: 59, FrameCapHz: &capped}); err != nil {
		t.Fatal(err)
	}
	st.Close()

	srv := New(Config{StorePath: p})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/runs", nil))

	var got []RunSummary
	decodeJSON(t, rec, &got)
	if len(got) != 1 || got[0].FrameCapHz == nil {
		t.Fatalf("frame_cap_hz absent from the list response: %+v", got)
	}
	if *got[0].FrameCapHz != 60 {
		t.Fatalf("frame_cap_hz = %v, want 60", *got[0].FrameCapHz)
	}
}

// An aggregate-only capture's FPS1PercentLow is zero-filled, not measured
// (see metrics.Metrics.Aggregate). The list response has to say which a run
// is, or the console can only print that zero as "0.00" - which reads as
// "the game dropped to zero fps". The field must also be PRESENT on a
// measured run rather than omitted, because the console treats a missing
// field (an older server) as unknown, not as measured.
func TestRunsCarryAggregateFlagSoTheUIDoesNotPrintAZeroFilledLow(t *testing.T) {
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range []struct {
		id  string
		agg bool
		low float64
	}{
		{"run-aggregate", true, 0},
		{"run-measured", false, 58.1},
	} {
		if err := st.RecordRun(bundle.Manifest{
			RunID: r.id, DeviceID: "d", PlatformID: "p", Workload: "w", Pass: 1,
			BundleHash: "h-" + r.id, CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
		}, metrics.Metrics{FrameCount: 10, FPSAvg: 60, FPS1PercentLow: r.low, Aggregate: r.agg}); err != nil {
			t.Fatal(err)
		}
	}
	st.Close()

	srv := New(Config{StorePath: p})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/runs", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var raw []map[string]any
	decodeJSON(t, rec, &raw)
	if len(raw) != 2 {
		t.Fatalf("runs = %d, want 2: %v", len(raw), raw)
	}
	want := map[string]bool{"run-aggregate": true, "run-measured": false}
	for _, r := range raw {
		id, _ := r["run_id"].(string)
		v, ok := r["aggregate"]
		if !ok {
			t.Fatalf("run %s: aggregate key absent from the response; a measured run must say false, not omit it", id)
		}
		if v != want[id] {
			t.Fatalf("run %s: aggregate = %v, want %v", id, v, want[id])
		}
	}
}

// handleScore used to build score.Options with Quarantine left at its
// zero value unconditionally, so /api/score - the console's own numbers -
// included bundles an operator had quarantined through the CLI. That is the
// exact failure the whole quarantine mechanism exists to prevent, on the one
// surface an operator actually looks at. This proves the fix: a quarantined
// pass must both (a) drop out of the aggregate's own figures (n_passes,
// bundle_hashes) and (b) show up in "excluded" so the exclusion is visible on
// the response itself, not just absent from it.
func TestScoreExcludesQuarantinedBundleAndReportsIt(t *testing.T) {
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	// Three passes so that, after one is quarantined, two remain - clearing
	// score.minPasses (2) and letting the aggregate come back Valid, which is
	// what makes n_passes and bundle_hashes below a meaningful assertion
	// rather than an already-invalid aggregate that excludes everything.
	hashes := []string{strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)}
	for i, h := range hashes {
		if err := st.RecordRun(bundle.Manifest{
			RunID: fmt.Sprintf("run-q%d", i), DeviceID: "devA", PlatformID: "platA", Workload: "alien-isolation",
			Pass: i + 1, BundleHash: h, CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
		}, metrics.Metrics{FrameCount: 5, FPSAvg: 100 + float64(i), FPS1PercentLow: 90}); err != nil {
			t.Fatal(err)
		}
	}
	st.Close()

	srv := New(Config{
		StorePath: p,
		// A wide band (50%) so spread_pct alone cannot be the thing that
		// invalidates the aggregate - this test is about quarantine
		// filtering, not the spread gate.
		PlanDir:       seedPlanDir(t, []string{"alien-isolation"}, 50),
		QuarantineDir: seedQuarantineDir(t, hashes[0], "contaminated capture, see incident log"),
	})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var body map[string]any
	decodeJSON(t, rec, &body)
	prof, _ := body["profile"].(map[string]any)
	aggs, _ := prof["aggregates"].(map[string]any)
	agg, ok := aggs["alien-isolation"].(map[string]any)
	if !ok {
		t.Fatalf("no aggregate for alien-isolation in response: %v", prof["aggregates"])
	}

	if n := agg["n_passes"]; n != float64(2) {
		t.Fatalf("n_passes = %v, want 2 - the quarantined pass must not count toward it", n)
	}
	bundleHashes, _ := agg["bundle_hashes"].([]any)
	for _, bh := range bundleHashes {
		if bh == hashes[0] {
			t.Fatalf("bundle_hashes still contains the quarantined hash %s: %v - a quarantined bundle must not contribute to the figures", hashes[0], bundleHashes)
		}
	}

	excluded, _ := agg["excluded"].([]any)
	if len(excluded) != 1 {
		t.Fatalf("excluded = %v, want exactly the one quarantined bundle reported, not silently dropped", excluded)
	}
	entry, _ := excluded[0].(map[string]any)
	if entry["bundle_hash"] != hashes[0] {
		t.Fatalf("excluded[0].bundle_hash = %v, want %s", entry["bundle_hash"], hashes[0])
	}
	if entry["reason"] == "" || entry["reason"] == nil {
		t.Fatal("excluded[0].reason is empty; an exclusion nobody can evaluate is not reviewable")
	}
}

// A malformed quarantine entry (quarantine.Load's own hard-error path - see
// quarantine.go's parseEntry) must make the endpoint refuse the whole
// request, not silently fall back to an empty, exclude-nothing set and serve
// unfiltered figures. Falling back would reintroduce this task's exact bug
// behind a new trigger: a typo'd entry file instead of an unset field.
func TestScoreRefusesWhenQuarantineEntryIsMalformed(t *testing.T) {
	p := filepath.Join(t.TempDir(), "index.sqlite")
	st, err := store.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := st.RecordRun(bundle.Manifest{
			RunID: fmt.Sprintf("run-m%d", i), DeviceID: "devA", PlatformID: "platA", Workload: "alien-isolation",
			Pass: i + 1, BundleHash: fmt.Sprintf("%064d", i), CaptureSource: "benchmark", Primed: true, CacheWarmed: true,
		}, metrics.Metrics{FrameCount: 5, FPSAvg: 100, FPS1PercentLow: 90}); err != nil {
			t.Fatal(err)
		}
	}
	st.Close()

	// The hash fails bundleHashRe (not 64 lowercase hex characters), which is
	// quarantine.Load's own hard-refusal case, chosen specifically because it
	// is NOT something this handler's own validation catches first - the
	// failure must originate inside quarantine.Load for this test to exercise
	// the path it claims to.
	qDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(qDir, "bad.yaml"),
		[]byte("hash: not-a-valid-hash\nreason: r\nrecorded: \"2026-08-08\"\nby: test\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{
		StorePath:     p,
		PlanDir:       seedPlanDir(t, []string{"alien-isolation"}, 50),
		QuarantineDir: qDir,
	})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet,
		"/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA", nil))

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 - a malformed quarantine entry must refuse the request, not score without it: %s",
			rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "n_passes") || strings.Contains(rec.Body.String(), "rig_index") {
		t.Fatalf("the refusal still carried score figures: %s", rec.Body.String())
	}
	var body map[string]string
	decodeJSON(t, rec, &body)
	if body["error"] == "" {
		t.Fatal("500 carried no message; the UI renders this text directly")
	}
	// Same discipline as every other 500 in this package (see
	// TestInternalErrorsNeverDiscloseAPath): quarantine.Load's own error text
	// re-embeds the offending file's path, so it must never reach the caller
	// of an unauthenticated loopback server.
	if strings.ContainsAny(body["error"], `/\`) {
		t.Fatalf("error = %q leaks a filesystem path", body["error"])
	}
	if strings.Contains(body["error"], qDir) {
		t.Fatalf("error = %q discloses the configured quarantine directory %q", body["error"], qDir)
	}
}
