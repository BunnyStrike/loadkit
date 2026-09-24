package gamerecipe

import (
	"os"
	"path/filepath"
	"testing"
)

func writeRecipe(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestLoadReadsGameRecipe(t *testing.T) {
	dir := t.TempDir()
	writeRecipe(t, dir, "g.yaml", `
id: testgame
appid: "123"
result_format: cyberpunk
passes: 3
route_game_version: "2.31"
launcher: { name: RED, clear: "btn:a", needs_desktop: true }
settings_map:
  ray_tracing: RayTracing
  fsr_sharpness: FSR2_Sharpness
platforms:
  linux:
    settings_file: "{prefix}/UserSettings.json"
    result_dir: "{prefix}/benchmarkResults"
    route: testgame-benchmark
    quit_route: testgame-quit
`)
	rs, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	g, ok := rs["testgame"]
	if !ok {
		t.Fatalf("testgame not loaded: %v", rs)
	}
	if g.AppID != "123" || g.Passes != 3 || g.ResultFormat != "cyberpunk" {
		t.Errorf("got %+v", g)
	}
	if g.SettingsMap["ray_tracing"] != "RayTracing" {
		t.Errorf("settings_map = %v", g.SettingsMap)
	}
	if g.RouteGameVersion != "2.31" {
		t.Errorf("RouteGameVersion = %q, want %q", g.RouteGameVersion, "2.31")
	}
	if !g.Launcher.NeedsDesktop {
		t.Errorf("Launcher.NeedsDesktop = false, want true")
	}
	p, ok := g.PlatformFor("linux", "gamescope")
	if !ok || p.Route != "testgame-benchmark" {
		t.Errorf("PlatformFor = %+v, %v", p, ok)
	}
}

// TestLoadDefaultsRouteVersionAndDesktopFlagEmpty proves route_game_version
// and launcher.needs_desktop are optional: a recipe that omits both loads
// with the zero values (empty string / false), not an error - not every
// recipe declares them yet.
func TestLoadDefaultsRouteVersionAndDesktopFlagEmpty(t *testing.T) {
	dir := t.TempDir()
	writeRecipe(t, dir, "g.yaml", `
id: testgame2
appid: "124"
result_format: cyberpunk
launcher: { name: RED, clear: "btn:a" }
platforms:
  linux:
    settings_file: "{prefix}/UserSettings.json"
    result_dir: "{prefix}/benchmarkResults"
    route: testgame2-benchmark
`)
	rs, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	g := rs["testgame2"]
	if g.RouteGameVersion != "" {
		t.Errorf("RouteGameVersion = %q, want empty when not declared", g.RouteGameVersion)
	}
	if g.Launcher.NeedsDesktop {
		t.Errorf("Launcher.NeedsDesktop = true, want false when not declared")
	}
}

func TestAlienIsolationDeclaresItsVsyncLimiter(t *testing.T) {
	recipes, err := Load("../../recipes/games")
	if err != nil {
		t.Fatal(err)
	}
	r, ok := recipes["alien-isolation"]
	if !ok {
		t.Fatal("alien-isolation recipe missing")
	}
	if got := r.Limiters.GameSettings["Vertical Sync"]; got != "Off" {
		t.Fatalf("limiters.game_settings[\"Vertical Sync\"] = %q, want Off", got)
	}
}

func TestPlatformForUnsupportedIsFalse(t *testing.T) {
	g := GameRecipe{Platforms: map[string]Platform{"linux": {Route: "r"}}}
	if _, ok := g.PlatformFor("darwin", ""); ok {
		t.Error("PlatformFor(darwin) = true, but recipe has no mac section; must be not-runnable")
	}
}

func TestLoadRejectsRecipeWithNoPlatforms(t *testing.T) {
	dir := t.TempDir()
	writeRecipe(t, dir, "bad.yaml", "id: x\nappid: \"1\"\n")
	if _, err := Load(dir); err == nil {
		t.Fatal("Load() = nil for a recipe with no platforms; it can never run")
	}
}

func TestShippedCyberpunkRecipeIsValid(t *testing.T) {
	rs, err := Load("../../recipes/games")
	if err != nil {
		t.Fatalf("shipped game recipes do not load: %v", err)
	}
	g, ok := rs["cyberpunk2077"]
	if !ok {
		t.Fatal("cyberpunk2077 recipe missing")
	}
	if g.RouteGameVersion != "2.31" {
		t.Errorf("cyberpunk2077 RouteGameVersion = %q, want %q (the version verified on hardware)", g.RouteGameVersion, "2.31")
	}
}

func TestLoadReadsModals(t *testing.T) {
	recipes, err := Load("../../recipes/games")
	if err != nil {
		t.Fatal(err)
	}
	cp, ok := recipes["cyberpunk2077"]
	if !ok {
		t.Fatal("cyberpunk2077 recipe missing")
	}
	lin, ok := cp.PlatformFor("linux", "")
	if !ok {
		t.Fatal("linux platform missing")
	}
	if len(lin.Modals) == 0 {
		t.Fatal("linux platform declares no modals")
	}
	m := lin.Modals[0]
	if m.Name == "" || m.Reference == "" || m.Dismiss == "" {
		t.Errorf("modal has empty required field: %+v", m)
	}
	if m.Region[2] <= m.Region[0] || m.Region[3] <= m.Region[1] {
		t.Errorf("modal region is not a positive area: %v", m.Region)
	}
}

func TestLoadReadsLauncherDetect(t *testing.T) {
	recipes, err := Load("../../recipes/games")
	if err != nil {
		t.Fatal(err)
	}
	cp := recipes["cyberpunk2077"]
	if cp.Launcher.Process == "" {
		t.Error("launcher.process is empty; needed to clear a stale launcher between passes")
	}
	if cp.Launcher.Detect == nil {
		t.Fatal("launcher.detect is nil; the detection-gated clear needs it")
	}
	d := cp.Launcher.Detect
	if d.Reference == "" || d.Threshold <= 0 {
		t.Errorf("launcher.detect missing reference/threshold: %+v", d)
	}
	if d.Region[2] <= d.Region[0] || d.Region[3] <= d.Region[1] {
		t.Errorf("launcher.detect region is not a positive area: %v", d.Region)
	}
}

func TestKindDefaultsToGameBenchmark(t *testing.T) {
	recipes, err := Load("../../recipes/games")
	if err != nil {
		t.Fatal(err)
	}
	cp, ok := recipes["cyberpunk2077"]
	if !ok {
		t.Fatal("cyberpunk2077 missing")
	}
	if cp.IsStandalone() {
		t.Error("cyberpunk2077 has no kind; must default to game_benchmark (not standalone)")
	}
}

func TestStandaloneRecipeParses(t *testing.T) {
	dir := t.TempDir()
	yaml := "id: demo\nappid: \"1\"\nkind: standalone_benchmark\nresult_format: demo\n" +
		"launch_args:\n  - \"-benchmark\"\n  - \"-engine_settings=BENCHMARK.TXT\"\n" +
		"platforms:\n  linux:\n    install_dir: \"{steamapps}/common/Demo\"\n" +
		"    trigger_file: BENCHMARK.TXT\n    template_file: BENCHMARK_TEMPLATE.TXT\n    result_glob: \"OUTPUT*.TXT\"\n" +
		"    process_name: DEMO.exe\n"
	if err := os.WriteFile(filepath.Join(dir, "demo.yaml"), []byte(yaml), 0o644); err != nil {
		t.Fatal(err)
	}
	recipes, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	d := recipes["demo"]
	if !d.IsStandalone() {
		t.Fatal("kind standalone_benchmark not detected")
	}
	lin, _ := d.PlatformFor("linux", "")
	if lin.InstallDir == "" || lin.TriggerFile != "BENCHMARK.TXT" || lin.TemplateFile == "" || lin.ResultGlob != "OUTPUT*.TXT" {
		t.Errorf("standalone platform fields not loaded: %+v", lin)
	}
	if lin.ProcessName != "DEMO.exe" {
		t.Errorf("ProcessName = %q, want %q (process_name must load for standalone completion detection)", lin.ProcessName, "DEMO.exe")
	}
	wantArgs := []string{"-benchmark", "-engine_settings=BENCHMARK.TXT"}
	if len(d.LaunchArgs) != len(wantArgs) {
		t.Fatalf("LaunchArgs = %v, want %v", d.LaunchArgs, wantArgs)
	}
	for i, a := range wantArgs {
		if d.LaunchArgs[i] != a {
			t.Errorf("LaunchArgs[%d] = %q, want %q", i, d.LaunchArgs[i], a)
		}
	}
}

func TestShippedAlienIsolationRecipeIsValid(t *testing.T) {
	rs, err := Load("../../recipes/games")
	if err != nil {
		t.Fatalf("shipped game recipes do not load: %v", err)
	}
	ai, ok := rs["alien-isolation"]
	if !ok {
		t.Fatal("alien-isolation recipe missing")
	}
	if !ai.IsStandalone() {
		t.Error("alien-isolation must be kind standalone_benchmark")
	}
	if ai.ResultFormat != "alien-isolation" {
		t.Errorf("result_format = %q", ai.ResultFormat)
	}
	if len(ai.LaunchArgs) == 0 || ai.LaunchArgs[0] != "-benchmark" {
		t.Errorf("launch_args must start with -benchmark: %v", ai.LaunchArgs)
	}
	lin, ok := ai.PlatformFor("linux", "")
	if !ok {
		t.Fatal("linux platform missing")
	}
	if lin.InstallDir == "" || lin.TriggerFile == "" || lin.TemplateFile == "" ||
		lin.ResultGlob == "" || lin.ProcessName != "AI.exe" {
		t.Errorf("standalone platform fields incomplete: %+v", lin)
	}
	if lin.RunMode != "proton" {
		t.Errorf("alien-isolation linux RunMode = %q, want %q (Windows exe under Proton; native Linux port ignores -benchmark)", lin.RunMode, "proton")
	}
	win, ok := ai.PlatformFor("windows", "")
	if !ok {
		t.Fatal("windows platform missing (alien-isolation runs natively on Windows too)")
	}
	if win.RunMode != "native" {
		t.Errorf("alien-isolation windows RunMode = %q, want %q", win.RunMode, "native")
	}
	if win.InstallDir == "" || win.TriggerFile == "" || win.TemplateFile == "" ||
		win.ResultGlob == "" || win.ProcessName != "AI.exe" {
		t.Errorf("windows standalone platform fields incomplete: %+v", win)
	}
}

// TestShippedPortal2RecipeIsValid proves the launch-arg-only Portal 2 recipe
// (no trigger/template file - timedemo is driven entirely by launch_args)
// loads and is well-formed.
func TestShippedPortal2RecipeIsValid(t *testing.T) {
	rs, err := Load("../../recipes/games")
	if err != nil {
		t.Fatalf("shipped game recipes do not load: %v", err)
	}
	p2, ok := rs["portal2"]
	if !ok {
		t.Fatal("portal2 recipe missing")
	}
	if !p2.IsStandalone() {
		t.Error("portal2 must be kind standalone_benchmark")
	}
	if p2.ResultFormat != "source-timedemo" {
		t.Errorf("result_format = %q, want %q", p2.ResultFormat, "source-timedemo")
	}
	foundTimedemo := false
	for _, a := range p2.LaunchArgs {
		if a == "+timedemo" {
			foundTimedemo = true
		}
	}
	if !foundTimedemo {
		t.Errorf("launch_args must contain +timedemo: %v", p2.LaunchArgs)
	}
	lin, ok := p2.PlatformFor("linux", "")
	if !ok {
		t.Fatal("linux platform missing")
	}
	if lin.TemplateFile != "" || lin.TriggerFile != "" {
		t.Errorf("portal2 is launch-arg-only; TemplateFile/TriggerFile must be empty, got template=%q trigger=%q", lin.TemplateFile, lin.TriggerFile)
	}
	if lin.RunMode != "native" {
		t.Errorf("portal2 linux RunMode = %q, want %q (switched to the native portal2_linux binary)", lin.RunMode, "native")
	}
	if lin.ProcessName != "portal2_linux" {
		t.Errorf("portal2 linux ProcessName = %q, want %q (native binary, not the Proton Windows exe)", lin.ProcessName, "portal2_linux")
	}
	win, ok := p2.PlatformFor("windows", "")
	if !ok {
		t.Fatal("windows platform missing (portal2 runs natively on Windows too)")
	}
	if win.RunMode != "native" {
		t.Errorf("portal2 windows RunMode = %q, want %q", win.RunMode, "native")
	}
	if win.ProcessName != "portal2.exe" {
		t.Errorf("portal2 windows ProcessName = %q, want %q", win.ProcessName, "portal2.exe")
	}
	if win.InstallDir == "" || win.ResultGlob == "" {
		t.Errorf("windows platform fields incomplete: %+v", win)
	}
}

func TestLoadRejectsInvalidRequiresSession(t *testing.T) {
	dir := t.TempDir()
	yaml := "id: badsess\nappid: \"1\"\nrequires_session: gamemode\nplatforms:\n  linux:\n    route: r\n"
	if err := os.WriteFile(filepath.Join(dir, "badsess.yaml"), []byte(yaml), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Fatal("Load accepted requires_session: gamemode; want error")
	}
}

func TestLoadAcceptsValidRequiresSessionAndNotes(t *testing.T) {
	dir := t.TempDir()
	yaml := "id: goodsess\nappid: \"1\"\nrequires_session: desktop\nnotes: needs a real desktop\nplatforms:\n  linux:\n    route: r\n"
	if err := os.WriteFile(filepath.Join(dir, "goodsess.yaml"), []byte(yaml), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	g := got["goodsess"]
	if g.RequiresSession != "desktop" || g.Notes != "needs a real desktop" {
		t.Fatalf("got RequiresSession=%q Notes=%q", g.RequiresSession, g.Notes)
	}
}

func TestPlatformParsesCheckpoints(t *testing.T) {
	dir := t.TempDir()
	writeRecipe(t, dir, "demo.yaml", `
id: demo
appid: "1"
kind: standalone_benchmark
result_format: demo
platforms:
  linux:
    checkpoints:
      - name: graphics_tab
        reference: assets/demo-graphics.png
        region: [0.1, 0.2, 0.3, 0.4]
        threshold: 0.05
        aspect: "16:9"
`)
	recipes, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	r, ok := recipes["demo"]
	if !ok {
		t.Fatal("demo recipe not loaded")
	}
	cps := r.Platforms["linux"].Checkpoints
	if len(cps) != 1 {
		t.Fatalf("want 1 checkpoint, got %d", len(cps))
	}
	c := cps[0]
	if c.Name != "graphics_tab" || c.Aspect != "16:9" || c.Threshold != 0.05 {
		t.Errorf("bad checkpoint: %+v", c)
	}
	if c.Region != [4]float64{0.1, 0.2, 0.3, 0.4} {
		t.Errorf("bad region: %v", c.Region)
	}
}

// TestPlatformParsesNormalizeTo proves normalize_to round-trips through YAML
// for both Modal and Checkpoint, and that an empty normalize_to (the vast
// majority of recipes, which predate this field) loads as "" rather than
// some other default — Match itself treats "" as NormalizeToFrame, but
// gamerecipe's job is just to carry the YAML value through unchanged.
func TestPlatformParsesNormalizeTo(t *testing.T) {
	dir := t.TempDir()
	writeRecipe(t, dir, "demo.yaml", `
id: demo
appid: "1"
kind: standalone_benchmark
result_format: demo
platforms:
  linux:
    modals:
      - name: cd
        reference: assets/cd.png
        region: [0.1, 0.2, 0.3, 0.4]
        threshold: 0.05
        dismiss: "btn:a"
    checkpoints:
      - name: graphics_tab
        reference: assets/demo-graphics.png
        region: [0.1, 0.2, 0.3, 0.4]
        threshold: 0.05
      - name: menu_background
        reference: assets/demo-menu.png
        region: [0.1, 0.2, 0.3, 0.4]
        threshold: 0.05
        normalize_to: content
`)
	recipes, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	plat := recipes["demo"].Platforms["linux"]
	if got := plat.Modals[0].NormalizeTo; got != "" {
		t.Errorf("modal cd: NormalizeTo = %q, want empty (predates the field)", got)
	}
	if got := plat.Checkpoints[0].NormalizeTo; got != "" {
		t.Errorf("checkpoint graphics_tab: NormalizeTo = %q, want empty", got)
	}
	if got := plat.Checkpoints[1].NormalizeTo; got != "content" {
		t.Errorf("checkpoint menu_background: NormalizeTo = %q, want %q", got, "content")
	}
}

// TestLoadRejectsInvalidNormalizeTo proves Load fails loud on a typo'd
// normalize_to (e.g. "contents") at recipe-load time, rather than leaving it
// to fail deep inside a run at screendetect.Match — mirroring
// TestLoadRejectsInvalidRequiresSession's pattern for the other enum-like
// recipe field.
func TestLoadRejectsInvalidNormalizeTo(t *testing.T) {
	dir := t.TempDir()
	writeRecipe(t, dir, "demo.yaml", `
id: demo
appid: "1"
kind: standalone_benchmark
result_format: demo
platforms:
  linux:
    checkpoints:
      - name: graphics_tab
        reference: assets/demo-graphics.png
        region: [0.1, 0.2, 0.3, 0.4]
        threshold: 0.05
        normalize_to: contents
`)
	if _, err := Load(dir); err == nil {
		t.Fatal("Load accepted normalize_to: contents (typo of 'content'); want error")
	}
}

// TestLoadSkipsRouteYamlFiles proves Load skips *-fixed.route.yaml files
// (AI-candidate routes colocated with recipes) and only loads *.yaml recipe files.
func TestLoadSkipsRouteYamlFiles(t *testing.T) {
	dir := t.TempDir()
	// Write a valid recipe
	writeRecipe(t, dir, "demo.yaml", `
id: demo
appid: "1"
kind: fixed_route
platforms:
  linux:
    route: demo-fixed
`)
	// Write a route file beside it (should be skipped, not parsed as a recipe)
	routeContent := `
name: demo-fixed
steps:
  - btn:a
  - capture:60
`
	if err := os.WriteFile(filepath.Join(dir, "demo-fixed.route.yaml"), []byte(routeContent), 0o644); err != nil {
		t.Fatal(err)
	}
	rs, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	// Should load "demo" and not error on the colocated route file
	if _, ok := rs["demo"]; !ok {
		t.Fatal("Load did not load demo recipe")
	}
	if len(rs) != 1 {
		t.Fatalf("Load loaded %d recipes, want 1; got %v", len(rs), rs)
	}
}

// TestLoadEmptyDirWithOnlyRouteFiles proves Load returns empty map (non-error)
// when dir contains only .route.yaml files and no *.yaml recipe files.
func TestLoadEmptyDirWithOnlyRouteFiles(t *testing.T) {
	dir := t.TempDir()
	// Write only a route file (should be skipped)
	routeContent := `
name: foo-fixed
steps:
  - btn:a
`
	if err := os.WriteFile(filepath.Join(dir, "foo-fixed.route.yaml"), []byte(routeContent), 0o644); err != nil {
		t.Fatal(err)
	}
	rs, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(rs) != 0 {
		t.Fatalf("Load returned %d recipes, want 0; got %v", len(rs), rs)
	}
}
