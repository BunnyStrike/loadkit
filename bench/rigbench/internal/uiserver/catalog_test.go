package uiserver

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDevicesReadsTheRegistry(t *testing.T) {
	dir := t.TempDir()
	reg := filepath.Join(dir, "devices.json")
	if err := os.WriteFile(reg, []byte(`{"devices":[
		{"alias":"steammachine","host":"192.0.2.10","user":"deck",
		 "device_id":"dd2893b5b4d4b3b8","platform_id":"b4b7fd2c7514086d",
		 "cpu":"AMD Custom CPU 1772","board":"Valve Fremont","os":"steamos","session":"gamescope"}]}`), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{DevicesPath: reg})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/devices", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var got []Device
	decodeJSON(t, rec, &got)
	if len(got) != 1 || got[0].Alias != "steammachine" || got[0].DeviceID != "dd2893b5b4d4b3b8" {
		t.Fatalf("devices = %+v, want the one registered device", got)
	}
}

// The registry lives outside the repo and is a convenience index, not evidence.
// A missing file is the normal state on a fresh machine and must not 500.
func TestDevicesMissingRegistryIsEmptyNotAnError(t *testing.T) {
	srv := New(Config{DevicesPath: filepath.Join(t.TempDir(), "absent.json")})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/devices", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 with an empty list on a machine that has registered no devices", rec.Code)
	}
	var got []Device
	decodeJSON(t, rec, &got)
	if len(got) != 0 {
		t.Fatalf("devices = %+v, want empty", got)
	}
}

func TestGamesListsRecipes(t *testing.T) {
	dir := t.TempDir()
	// gamerecipe.Load rejects any recipe with no platforms ("it can never
	// run") regardless of kind, so the fixture needs a minimal platforms
	// entry even though the UI-facing fields under test don't touch it.
	if err := os.WriteFile(filepath.Join(dir, "alien.yaml"), []byte(
		"id: alien-isolation\nappid: \"214490\"\nkind: standalone_benchmark\nrequires_session: any\npasses: 3\n"+
			"platforms:\n  linux:\n    run_mode: native\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{RecipeDir: dir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/games", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var got []GameSummary
	decodeJSON(t, rec, &got)
	if len(got) != 1 || got[0].ID != "alien-isolation" {
		t.Fatalf("games = %+v, want alien-isolation", got)
	}
	if got[0].Kind != "standalone_benchmark" {
		t.Fatalf("Kind = %q; the UI needs it to know a run needs no input serve", got[0].Kind)
	}
	if got[0].RequiresSession != "any" {
		t.Fatalf("RequiresSession = %q; the UI gates the launch button on it", got[0].RequiresSession)
	}
}

// A recipe with no `kind:` line is the menu-nav path (see
// gamerecipe.KindGameBenchmark), not an absence of a path. Before this test
// existed, handleGames re-derived its own fallback name ("route_driven") that
// appeared nowhere else in the codebase and was easy to confuse with the
// genuinely different fixed_route kind - this pins the handler to
// gamerecipe's own vocabulary instead.
func TestGamesDefaultsEmptyKindToGameBenchmark(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "menu-nav.yaml"), []byte(
		"id: menu-nav-game\nappid: \"1\"\nrequires_session: any\npasses: 3\n"+
			"platforms:\n  linux:\n    run_mode: native\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{RecipeDir: dir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/games", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var got []GameSummary
	decodeJSON(t, rec, &got)
	if len(got) != 1 || got[0].Kind != "game_benchmark" {
		t.Fatalf("games = %+v, want Kind=game_benchmark (gamerecipe.KindGameBenchmark) for an empty kind:", got)
	}
}

func TestPlansListsPlanFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "tier0.yaml"), []byte(
		"name: tier0\npasses: 3\nworkloads:\n  - blender-monster\n  - y-cruncher\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{PlanDir: dir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/plans", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var got []PlanSummary
	decodeJSON(t, rec, &got)
	if len(got) != 1 || got[0].Name != "tier0" || got[0].File != "tier0.yaml" ||
		len(got[0].Workloads) != 2 {
		t.Fatalf("plans = %+v, want the one tier0 plan with 2 workloads", got)
	}
}

// A plan directory the operator has never created (e.g. a fresh checkout
// before any plan is authored) is the normal state, not an error.
func TestPlansMissingDirIsEmptyNotAnError(t *testing.T) {
	srv := New(Config{PlanDir: filepath.Join(t.TempDir(), "absent")})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/plans", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 with an empty list for a missing plan dir", rec.Code)
	}
	var got []PlanSummary
	decodeJSON(t, rec, &got)
	if len(got) != 0 {
		t.Fatalf("plans = %+v, want empty", got)
	}
}

// One malformed plan (here: no workloads, which plan.Load rejects outright)
// must not hide every other, valid plan from the UI - handlePlans skips it
// and keeps going rather than failing the whole listing.
func TestPlansMalformedFileIsSkippedNotFatal(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "good.yaml"), []byte(
		"name: good\npasses: 3\nworkloads:\n  - 7zip\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "bad.yaml"), []byte(
		"name: bad\npasses: 3\nworkloads: []\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{PlanDir: dir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/plans", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var got []PlanSummary
	decodeJSON(t, rec, &got)
	if len(got) != 1 || got[0].Name != "good" {
		t.Fatalf("plans = %+v, want only the good plan, with the malformed one silently skipped", got)
	}
}

func TestRoutesListsRouteFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "quit.route.yaml"), []byte(
		"name: quit\nsteps:\n  - btn:b\n  - wait:2000\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{RouteDir: dir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/routes", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var got []RouteSummary
	decodeJSON(t, rec, &got)
	if len(got) != 1 || got[0].Name != "quit" || got[0].Steps != 2 {
		t.Fatalf("routes = %+v, want the one quit route with 2 steps", got)
	}
}

// filepath.Glob (which route.LoadDir uses) does not error on a missing
// directory - a route dir the operator has never created is the normal state
// on a fresh checkout, not an error.
func TestRoutesMissingDirIsEmptyNotAnError(t *testing.T) {
	srv := New(Config{RouteDir: filepath.Join(t.TempDir(), "absent")})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/routes", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 with an empty list for a missing route dir", rec.Code)
	}
	var got []RouteSummary
	decodeJSON(t, rec, &got)
	if len(got) != 0 {
		t.Fatalf("routes = %+v, want empty", got)
	}
}

// A *.route.yaml that fails to parse (here: no steps, which route.Load
// rejects) is a REAL, actionable problem - unlike a missing directory, this
// must not render as "no routes configured". Before the fix, handleRoutes
// folded every route.LoadDir error into a 200 [], making a corrupt route file
// indistinguishable from a clean machine that has authored none.
func TestRoutesMalformedFileIsErrorNotEmptyList(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "broken.route.yaml"), []byte(
		"name: broken\nsteps: []\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := New(Config{RouteDir: dir})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/routes", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, body = %s; want 500 - a malformed route file must not be indistinguishable from no routes configured",
			rec.Code, rec.Body.String())
	}
}
