package uiserver

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// seedDevices writes a one-device registry (the same shape as
// catalog_test.go's TestDevicesReadsTheRegistry fixture) and returns its
// path, suitable for Config.DevicesPath.
func seedDevices(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	reg := filepath.Join(dir, "devices.json")
	if err := os.WriteFile(reg, []byte(`{"devices":[
		{"alias":"steammachine","host":"192.0.2.10","user":"deck",
		 "device_id":"dd2893b5b4d4b3b8","platform_id":"b4b7fd2c7514086d",
		 "cpu":"AMD Custom CPU 1772","board":"Valve Fremont","os":"steamos","session":"gamescope"}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	return reg
}

// seedRecipes writes a one-recipe directory and returns it, suitable for
// Config.RecipeDir. gamerecipe.Load rejects any recipe with no platforms
// ("no platforms; it can never run") regardless of kind, so the fixture
// carries a minimal platforms entry even though the UI-facing fields under
// test don't touch it - see catalog_test.go's TestGamesListsRecipes, which
// this is modelled on.
func seedRecipes(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "alien.yaml"), []byte(
		"id: alien-isolation\nappid: \"214490\"\nkind: standalone_benchmark\nrequires_session: any\npasses: 3\n"+
			"platforms:\n  linux:\n    run_mode: native\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// diffLines renders a line-oriented diff of two strings good enough to spot a
// drifted JSON field at a glance: every line index where the two disagree is
// printed with the fixture's line prefixed "-" and the freshly marshaled
// line prefixed "+", git-diff style. It is not an LCS diff (an insertion
// shifts every following line into "differs"), which is an acceptable
// trade-off for small, mostly-flat golden files where the point is "notice
// something changed and where", not "produce a minimal edit script".
func diffLines(want, got string) string {
	wl := strings.Split(want, "\n")
	gl := strings.Split(got, "\n")
	max := len(wl)
	if len(gl) > max {
		max = len(gl)
	}
	var b strings.Builder
	for i := 0; i < max; i++ {
		var w, g string
		if i < len(wl) {
			w = wl[i]
		}
		if i < len(gl) {
			g = gl[i]
		}
		if w != g {
			fmt.Fprintf(&b, "  line %d:\n    - %s\n    + %s\n", i+1, w, g)
		}
	}
	return b.String()
}

// TestAPIFixturesMatchGolden is the Go half of the Go<->zod parity check.
// The committed files under web/src/api/fixtures/ are golden: this test
// re-runs the real handlers and FAILS if a fresh response no longer matches
// what is on disk, rather than silently overwriting it. That distinction is
// the whole point of the mechanism - a test that always rewrites the golden
// file to match its own output can never fail, which means it proves
// nothing about drift; it only ever launders it into the next commit.
//
// The two sides are compared as DECODED JSON (json.Unmarshal into `any`,
// then reflect.DeepEqual), not as raw bytes, so neither map key ordering nor
// indentation can produce a spurious failure - only a genuine difference in
// shape or value can.
//
// To intentionally update a fixture after a real, reviewed handler change,
// re-run with the escape hatch set:
//
//	UPDATE_FIXTURES=1 CGO_ENABLED=0 go test ./internal/uiserver/ -run TestAPIFixturesMatchGolden
//
// then inspect the diff in `git diff` before committing it - the same
// discipline as reviewing any other golden-file change.
func TestAPIFixturesMatchGolden(t *testing.T) {
	dir := filepath.Join("web", "src", "api", "fixtures")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}

	update := os.Getenv("UPDATE_FIXTURES") == "1"

	srv := New(Config{
		StorePath:   seedStore(t),
		DevicesPath: seedDevices(t),
		RecipeDir:   seedRecipes(t),
		// /api/score needs a loadable plan (handleScore reads its workload set
		// from --plans, defaulting to tier0.yaml) naming a workload that is
		// actually indexed in the seeded store, so its aggregate has
		// something to report.
		//
		// The plan names TWO workloads while the store only holds passes for
		// one, on purpose. `workloads` in the response is the REQUESTED list
		// echoed from the plan; `profile.aggregates` is what the index could
		// actually answer with (profile.Build only aggregates a workload with
		// `len(rows) > 0`). A fixture where those two sets are identical
		// cannot tell a UI reviewer that they are different sets at all -
		// which is precisely how the Score screen came to print the requested
		// list under the label "workloads scored". This asymmetry is baked
		// into the golden fixture so the console's rendering of the
		// distinction is exercised against real handler output.
		PlanDir: seedPlanDir(t, []string{"alien-isolation", "cyberpunk2077"}, 5),
	})

	for _, tc := range []struct {
		name string
		path string
	}{
		{"runs", "/api/runs"},
		{"devices", "/api/devices"},
		{"games", "/api/games"},
		// baseline == device/platform is the minimal case that makes
		// profile.Build succeed (a score without ANY named baseline 400s;
		// this is not testing baselining itself, just the envelope shape).
		{"score", "/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, tc.path, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("%s = %d, body %s", tc.path, rec.Code, rec.Body.String())
			}
			var got any
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatalf("%s did not return valid JSON: %v", tc.path, err)
			}
			gotRaw, err := json.MarshalIndent(got, "", "  ")
			if err != nil {
				t.Fatal(err)
			}

			fixturePath := filepath.Join(dir, tc.name+".json")

			if update {
				if err := os.WriteFile(fixturePath, gotRaw, 0o644); err != nil {
					t.Fatal(err)
				}
				return
			}

			wantRaw, err := os.ReadFile(fixturePath)
			if err != nil {
				t.Fatalf("no committed fixture at %s: %v\n(re-run with UPDATE_FIXTURES=1 to create/refresh it, then review the diff before committing)", fixturePath, err)
			}
			var want any
			if err := json.Unmarshal(wantRaw, &want); err != nil {
				t.Fatalf("committed fixture %s is not valid JSON: %v", fixturePath, err)
			}

			if !reflect.DeepEqual(want, got) {
				t.Fatalf("%s drifted from the committed fixture %s - the Go handler and the zod schema are two independent descriptions of this shape, and this is what stops them silently disagreeing:\n%s\nRe-run with UPDATE_FIXTURES=1 if this drift is an intended, reviewed change.",
					tc.path, fixturePath, diffLines(string(wantRaw), string(gotRaw)))
			}
		})
	}
}
