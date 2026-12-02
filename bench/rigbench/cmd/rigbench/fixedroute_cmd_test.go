package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
)

func TestPickAccountDir(t *testing.T) {
	// The save parent holds one all-digits account folder plus noise dirs.
	got, err := pickAccountDir([]string{"Screenshots", "76561197969473924", "logs"})
	if err != nil {
		t.Fatal(err)
	}
	if got != "76561197969473924" {
		t.Errorf("got %q, want the STEAMID64 dir", got)
	}
}

func TestPickAccountDirNoneIsError(t *testing.T) {
	if _, err := pickAccountDir([]string{"Screenshots", "logs"}); err == nil {
		t.Fatal("no account dir must error, not guess")
	}
}

func TestPickAccountDirAmbiguousIsError(t *testing.T) {
	// Two account folders: the runner must NOT guess which is the real save.
	if _, err := pickAccountDir([]string{"76561197969473924", "76561190000000000"}); err == nil {
		t.Fatal("ambiguous account dirs must error")
	}
}

func TestNewestMangoHudLogPicksNewestNonSummary(t *testing.T) {
	dir := t.TempDir()
	since := time.Now().Add(-time.Hour)
	older := filepath.Join(dir, "Spider-Man_2026-07-26_10-00-00.csv")
	newer := filepath.Join(dir, "Spider-Man_2026-07-26_11-00-00.csv")
	summary := filepath.Join(dir, "Spider-Man_2026-07-26_11-00-00_summary.csv")
	for _, f := range []string{older, newer, summary} {
		if err := os.WriteFile(f, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// Make `newer` genuinely newest, `summary` newer still (to prove it's excluded).
	must := func(p string, ago time.Duration) {
		ts := time.Now().Add(-ago)
		if err := os.Chtimes(p, ts, ts); err != nil {
			t.Fatal(err)
		}
	}
	must(older, 30*time.Minute)
	must(newer, 10*time.Minute)
	must(summary, 1*time.Minute) // newest by mtime, but a _summary file

	got, err := newestMangoHudLog(dir, since)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(got) != "Spider-Man_2026-07-26_11-00-00.csv" {
		t.Errorf("got %q, want the newest non-summary CSV", filepath.Base(got))
	}
}

func TestNewestMangoHudLogIgnoresLogsBeforeSince(t *testing.T) {
	dir := t.TempDir()
	old := filepath.Join(dir, "Spider-Man_2020-01-01_00-00-00.csv")
	if err := os.WriteFile(old, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	ts := time.Now().Add(-2 * time.Hour)
	_ = os.Chtimes(old, ts, ts)
	// `since` is one hour ago; the only log is two hours old -> no fresh log.
	if _, err := newestMangoHudLog(dir, time.Now().Add(-time.Hour)); err == nil {
		t.Fatal("a log older than `since` must not count as this run's log")
	}
}

func TestNewestMangoHudLogEmptyDirIsError(t *testing.T) {
	if _, err := newestMangoHudLog(t.TempDir(), time.Now().Add(-time.Hour)); err == nil {
		t.Fatal("no logs at all must error (MangoHud never armed)")
	}
}

// TestFixedRoutePassImportOptionsCarriesCacheWarmed is the regression guard
// for the bug this commit fixes: --cache-warmed reached gamerun's flag set
// (gamerun_cmd.go) but fixedRouteCmdOpts had no field to carry it and the
// fixed_route OnPass closure's importOptions literal never mentioned
// CacheWarmed at all, so it silently sealed cache_warmed:false for every
// fixed_route pass no matter what the operator asserted on the command line.
//
// Before the fix, fixedRouteCmdOpts had no cacheWarmed field, so this test did
// not compile; after adding the field without also threading it into
// fixedRoutePassImportOptions, o.CacheWarmed keeps its zero value (false) and
// this assertion fails. Both are exactly the failure mode this test exists to
// catch.
func TestFixedRoutePassImportOptionsCarriesCacheWarmed(t *testing.T) {
	o := fixedRouteCmdOpts{devID: "dev-test", platID: "plat-test", cacheWarmed: true}
	recipe := gamerecipe.GameRecipe{ID: "starfield"}
	rt := route.Route{Name: "benchmark-loop"}

	got := fixedRoutePassImportOptions(o, recipe, rt, "cache/starfield-benchmark", "sliced.csv", nil, 1)
	if !got.CacheWarmed {
		t.Error("fixedRoutePassImportOptions().CacheWarmed = false, want true: --cache-warmed must reach " +
			"the fixed_route path's importOptions the same way it reaches the menu-nav and standalone paths")
	}
}

// TestFixedRoutePassImportOptionsDefaultsCacheWarmedFalse is the other half:
// an operator who does NOT pass --cache-warmed must still get cache_warmed:
// false (the safe default - a cold-cache run under-reports, and defaulting
// true would fabricate provenance). This proves the fix makes the claim
// reachable, not automatic.
func TestFixedRoutePassImportOptionsDefaultsCacheWarmedFalse(t *testing.T) {
	o := fixedRouteCmdOpts{devID: "dev-test", platID: "plat-test"} // cacheWarmed left at its zero value
	recipe := gamerecipe.GameRecipe{ID: "starfield"}
	rt := route.Route{Name: "benchmark-loop"}

	got := fixedRoutePassImportOptions(o, recipe, rt, "cache/starfield-benchmark", "sliced.csv", nil, 1)
	if got.CacheWarmed {
		t.Error("fixedRoutePassImportOptions().CacheWarmed = true with no --cache-warmed given; " +
			"the default must stay false, never fabricated")
	}
}

// TestFixedRoutePassImportOptionsNeverClaimsPrimed guards against the OPPOSITE
// mistake to the CacheWarmed bug this file otherwise fixes: Primed must stay
// at its zero value (false) on this path, never hardcoded true. Primed means
// "the in-game settings were confirmed applied before this capture" (see
// --primed's definition, cmd/rigbench/import.go), not "the process
// relaunched" - and unlike the menu-nav/standalone paths (which call
// settings.Write, and in menu-nav's case verify the game's own resolution
// readback before sealing), ExecuteFixedRoute never writes an in-game
// setting and never confirms one. Asserting Primed: true here would fabricate
// a preflight gate that never ran - a worse defect than the one CacheWarmed
// fixes, since that one discarded a claim and this one would manufacture one.
// The findings log already records primed=false for fixed_route as deliberate
// ("weaker evidence, by design"); this test pins that it stays that way.
func TestFixedRoutePassImportOptionsNeverClaimsPrimed(t *testing.T) {
	o := fixedRouteCmdOpts{devID: "dev-test", platID: "plat-test"}
	recipe := gamerecipe.GameRecipe{ID: "spider-man-remastered"}
	rt := route.Route{Name: "rooftop-chase"}

	got := fixedRoutePassImportOptions(o, recipe, rt, "cache/spider-benchmark", "sliced.csv", nil, 1)
	if got.Primed {
		t.Error("fixedRoutePassImportOptions().Primed = true; this path never confirms in-game settings " +
			"were applied (no settings.Write, no readback), so it must NOT claim Primed - see " +
			"the findings log's \"primed=false ... weaker evidence, by design\" for fixed_route imports")
	}
}

// TestFixedRoutePassImportOptionsCacheWarmedReachesSealedManifest proves the
// flag survives the FULL path, not just the importOptions struct: build the
// exact importOptions fixedRoutePassImportOptions would hand to OnPass's
// doImport call, run it through doImport for real against a real MangoHud
// fixture log, and read the sealed bundle.Manifest back off disk (never the
// in-memory copy - doImport itself reads it back for the same reason). This
// is the test the bug report asked for: it fails against the pre-fix code,
// where CacheWarmed had nothing to read from and the manifest sealed false
// regardless of the operator's claim.
func TestFixedRoutePassImportOptionsCacheWarmedReachesSealedManifest(t *testing.T) {
	dir := t.TempDir()
	o := fixedRouteCmdOpts{
		devID: "dev-test", platID: "plat-test",
		bundleRoot:  filepath.Join(dir, "bundles"),
		store:       filepath.Join(dir, "index.sqlite"),
		cacheWarmed: true,
	}
	recipe := gamerecipe.GameRecipe{ID: "starfield"}
	rt := route.Route{Name: "benchmark-loop"}
	settings := map[string]string{"resolution": "1920x1080", "preset": "high"}

	opts := fixedRoutePassImportOptions(o, recipe, rt, "cache/starfield-benchmark", realGameLog, settings, 1)
	sealed, _, err := doImport(fakeLinuxRoot(), opts)
	if err != nil {
		t.Fatalf("doImport() = %v", err)
	}
	if !sealed.CacheWarmed {
		t.Error("sealed bundle.Manifest.CacheWarmed = false, want true: --cache-warmed was asserted but " +
			"did not survive into the sealed manifest on the fixed_route path")
	}
	// Primed must stay false all the way to the sealed manifest too - see
	// TestFixedRoutePassImportOptionsNeverClaimsPrimed for why. Recording
	// cache_warmed here does NOT by itself make this aggregate scoreable:
	// internal/score/aggregate.go still gates on Primed, which fixed_route
	// correctly never claims.
	if sealed.Primed {
		t.Error("sealed bundle.Manifest.Primed = true; fixed_route never confirms in-game settings were " +
			"applied and must not claim otherwise")
	}
}

func TestSaveIsolationBroken(t *testing.T) {
	curated := []string{"Autosave3_x.sfs", "README.md"}
	// Isolation held: live == curated.
	if extra := saveIsolationBroken([]string{"Autosave3_x.sfs", "README.md"}, curated); len(extra) != 0 {
		t.Errorf("isolation held but reported extras: %v", extra)
	}
	// Cloud re-synced other saves in.
	live := []string{"Autosave3_x.sfs", "README.md", "Autosave1_y.sfs", "Exitsave0_z.sfs"}
	extra := saveIsolationBroken(live, curated)
	if len(extra) != 2 {
		t.Fatalf("want 2 extra cloud saves, got %v", extra)
	}
}
