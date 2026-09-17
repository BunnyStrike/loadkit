package routereview

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
)

func TestPromoteCopiesAndFlipsStatus(t *testing.T) {
	root := t.TempDir()
	candDir := filepath.Join(root, "_candidates", "123")
	writeCandidate(t, candDir) // from routereview_test.go
	c, err := Load(candDir)
	if err != nil {
		t.Fatal(err)
	}
	routesDir := filepath.Join(root, "routes")
	recipesDir := filepath.Join(root, "recipes", "games")
	routePath, recipePath, err := Promote(c, routesDir, recipesDir, "james", "2026-09-16T00:00:00Z")
	if err != nil {
		t.Fatalf("Promote: %v", err)
	}
	// Route landed, parses, header rewritten.
	rt, err := route.Load(routePath)
	if err != nil {
		t.Fatalf("route.Load(%s): %v", routePath, err)
	}
	if _, _, err := route.SingleCapture(rt.Steps); err != nil {
		t.Errorf("promoted route lost its single capture: %v", err)
	}
	body, _ := os.ReadFile(routePath)
	if strings.Contains(string(body), "NOT reviewed") {
		t.Error("promoted route still carries the NOT-reviewed header")
	}
	if !strings.Contains(string(body), "REVIEWED + approved by james") {
		t.Error("promoted route missing the reviewed/approved marker")
	}
	// Recipe landed and parses; reference PNG copied.
	recipes, err := gamerecipe.Load(recipesDir)
	if err != nil {
		t.Fatalf("gamerecipe.Load: %v", err)
	}
	if _, ok := recipes["demo"]; !ok {
		t.Fatalf("promoted recipe 'demo' not loadable")
	}
	if _, err := os.Stat(filepath.Join(recipesDir, "demo-scene.png")); err != nil {
		t.Errorf("checkpoint reference png not copied to recipesDir: %v", err)
	}
	// Recipe provenance rewritten: no longer claims to be unreviewed, and
	// the still-useful operator checklist survives.
	recipeBody, _ := os.ReadFile(recipePath)
	if strings.Contains(string(recipeBody), "NOT reviewed") {
		t.Error("promoted recipe still carries the NOT-reviewed provenance line")
	}
	if !strings.Contains(string(recipeBody), "REVIEWED + approved by james") {
		t.Error("promoted recipe missing the reviewed/approved marker")
	}
	if !strings.Contains(string(recipeBody), "AI-DISCOVERED — verify: MangoHud") {
		t.Error("promoted recipe lost its operator checklist")
	}
	// candidate.status flipped.
	st, _ := os.ReadFile(filepath.Join(candDir, "candidate.status"))
	if strings.TrimSpace(string(st)) != "approved" {
		t.Errorf("candidate.status = %q, want approved", st)
	}
}

func TestRewriteProvenanceHeaderKeepsBodyParseable(t *testing.T) {
	in := "# AI-DISCOVERED CANDIDATE — NOT reviewed, NOT sealed.\n# Human MUST verify: scene is GPU-bound.\nname: demo-fixed\nsteps:\n  - btn:a\n  - capture:60\n"
	out := rewriteProvenanceHeader(in, "james", "2026-09-16")
	if strings.Contains(out, "NOT reviewed") || strings.Contains(out, "Human MUST verify") {
		t.Error("old provenance lines not removed")
	}
	if !strings.Contains(out, "REVIEWED + approved by james") {
		t.Error("reviewed marker missing")
	}
	if !strings.Contains(out, "name: demo-fixed") || !strings.Contains(out, "capture:60") {
		t.Error("route body altered")
	}
}

func TestPromoteDedupsAndHandlesMultipleReferences(t *testing.T) {
	root := t.TempDir()
	candDir := filepath.Join(root, "_candidates", "multi")

	// Write a candidate with TWO checkpoints: one shares the SAME reference,
	// one has a DIFFERENT reference. This tests dedup.
	os.MkdirAll(candDir, 0o755)
	os.WriteFile(filepath.Join(candDir, "multi-fixed.route.yaml"),
		[]byte("# AI-DISCOVERED CANDIDATE — NOT reviewed, NOT sealed.\nname: multi-fixed\nsteps:\n  - btn:a\n  - capture:60\n"), 0o644)
	recipe := "id: multi\nappid: \"999\"\nkind: fixed_route\nnotes: |\n  multi checkpoint test\n" +
		"platforms:\n  linux:\n    process_name: \"Multi.exe\"\n    route: multi-fixed\n    save_parent: \"\"\n    curated_save: \"\"\n" +
		"    checkpoints:\n      - name: scene-a-1\n        reference: scene-a.png\n        region: [0.2, 0.2, 0.8, 0.8]\n        threshold: 0.045\n        aspect: \"16:9\"\n        normalize_to: frame\n" +
		"      - name: scene-a-2\n        reference: scene-a.png\n        region: [0.2, 0.2, 0.8, 0.8]\n        threshold: 0.045\n        aspect: \"16:9\"\n        normalize_to: frame\n" +
		"      - name: scene-b\n        reference: scene-b.png\n        region: [0.2, 0.2, 0.8, 0.8]\n        threshold: 0.045\n        aspect: \"16:9\"\n        normalize_to: frame\n"
	os.WriteFile(filepath.Join(candDir, "multi.yaml"), []byte(recipe), 0o644)
	os.WriteFile(filepath.Join(candDir, "scene-a.png"), []byte("fake-png-a"), 0o644)
	os.WriteFile(filepath.Join(candDir, "scene-b.png"), []byte("fake-png-b"), 0o644)
	os.WriteFile(filepath.Join(candDir, "candidate.status"), []byte("unreviewed\n"), 0o644)
	os.WriteFile(filepath.Join(candDir, "discovery.json"),
		[]byte(`{"model":"gemma","verdict":"gpu_bound","confidence":0.9,"neurons_used":4200,"reproducibility":"proven","checkpoint_threshold":0.045,"captured_at":"2026-09-16T00:00:00Z"}`), 0o644)

	c, err := Load(candDir)
	if err != nil {
		t.Fatal(err)
	}

	routesDir := filepath.Join(root, "routes")
	recipesDir := filepath.Join(root, "recipes", "games")
	_, _, err = Promote(c, routesDir, recipesDir, "james", "2026-09-16T00:00:00Z")
	if err != nil {
		t.Fatalf("Promote: %v", err)
	}

	// Both distinct reference PNGs must land in recipesDir.
	if _, err := os.Stat(filepath.Join(recipesDir, "scene-a.png")); err != nil {
		t.Errorf("scene-a.png not copied: %v", err)
	}
	if _, err := os.Stat(filepath.Join(recipesDir, "scene-b.png")); err != nil {
		t.Errorf("scene-b.png not copied: %v", err)
	}
}

func TestPromoteErrorsOnMissingReference(t *testing.T) {
	root := t.TempDir()
	candDir := filepath.Join(root, "_candidates", "missing-ref")

	// Write a candidate whose recipe references a PNG that does NOT exist.
	os.MkdirAll(candDir, 0o755)
	os.WriteFile(filepath.Join(candDir, "missing-ref-fixed.route.yaml"),
		[]byte("# AI-DISCOVERED CANDIDATE — NOT reviewed, NOT sealed.\nname: missing-ref-fixed\nsteps:\n  - btn:a\n  - capture:60\n"), 0o644)
	recipe := "id: missing-ref\nappid: \"888\"\nkind: fixed_route\nnotes: |\n  missing ref test\n" +
		"platforms:\n  linux:\n    process_name: \"Missing.exe\"\n    route: missing-ref-fixed\n    save_parent: \"\"\n    curated_save: \"\"\n" +
		"    checkpoints:\n      - name: missing-scene\n        reference: nonexistent.png\n        region: [0.2, 0.2, 0.8, 0.8]\n        threshold: 0.045\n        aspect: \"16:9\"\n        normalize_to: frame\n"
	os.WriteFile(filepath.Join(candDir, "missing-ref.yaml"), []byte(recipe), 0o644)
	os.WriteFile(filepath.Join(candDir, "candidate.status"), []byte("unreviewed\n"), 0o644)
	os.WriteFile(filepath.Join(candDir, "discovery.json"),
		[]byte(`{"model":"gemma","verdict":"gpu_bound","confidence":0.9,"neurons_used":4200,"reproducibility":"proven","checkpoint_threshold":0.045,"captured_at":"2026-09-16T00:00:00Z"}`), 0o644)
	// Note: we do NOT write nonexistent.png

	c, err := Load(candDir)
	if err != nil {
		t.Fatal(err)
	}

	routesDir := filepath.Join(root, "routes")
	recipesDir := filepath.Join(root, "recipes", "games")
	_, _, err = Promote(c, routesDir, recipesDir, "james", "2026-09-16T00:00:00Z")
	if err == nil {
		t.Fatal("Promote should have returned an error for missing reference, but got nil")
	}
	if !strings.Contains(err.Error(), "nonexistent.png") {
		t.Errorf("error should mention missing reference, got: %v", err)
	}
}

func TestRewriteRecipeProvenanceKeepsChecklist(t *testing.T) {
	in := "id: demo\nnotes: |\n  AI-DISCOVERED CANDIDATE — model gemma, now. Verdict: gpu_bound. Reproducibility: proven.\n" +
		"  NOT reviewed. Human MUST verify the scene is GPU-bound, the checkpoint is scene-unique,\n" +
		"  and there is no RNG in view before this recipe is trusted.\n\n" +
		"  OPERATOR SETUP (one-time, before the first run):\n" +
		"  1. AI-DISCOVERED — verify: MangoHud launch options are armed for this game.\n" +
		"  2. AI-DISCOVERED — verify: process_name, save_parent, and curated_save below\n" +
		"     match the installed game; curate the benchmark save if curated_save is a stub.\n" +
		"platforms:\n  linux: {}\n"
	out := rewriteRecipeProvenance(in, "james", "2026-09-16")
	if strings.Contains(out, "NOT reviewed") {
		t.Error("NOT-reviewed marker not removed")
	}
	if !strings.Contains(out, "REVIEWED + approved by james on 2026-09-16.") {
		t.Error("reviewed marker missing")
	}
	if !strings.Contains(out, "1. AI-DISCOVERED — verify: MangoHud launch options are armed for this game.") {
		t.Error("operator checklist item 1 was altered or removed")
	}
	if !strings.Contains(out, "2. AI-DISCOVERED — verify: process_name") {
		t.Error("operator checklist item 2 was altered or removed")
	}
}

func TestRewriteRecipeProvenanceNoOpWhenMarkerAbsent(t *testing.T) {
	in := "id: demo\nnotes: |\n  hand-authored, already trusted.\nplatforms:\n  linux: {}\n"
	out := rewriteRecipeProvenance(in, "james", "2026-09-16")
	if out != in {
		t.Errorf("recipe without the NOT-reviewed marker should be left unchanged, got %q", out)
	}
}

// TestPromoteGuardsAgainstDestRouteOverwrite asserts Promote refuses to run
// when a file already sits at the destination route path — e.g. a
// hand-authored TRUSTED route sharing this candidate's route name — leaving
// that file untouched and the candidate NOT flipped to approved.
func TestPromoteGuardsAgainstDestRouteOverwrite(t *testing.T) {
	root := t.TempDir()
	candDir := filepath.Join(root, "_candidates", "123")
	writeCandidate(t, candDir)
	c, err := Load(candDir)
	if err != nil {
		t.Fatal(err)
	}
	routesDir := filepath.Join(root, "routes")
	recipesDir := filepath.Join(root, "recipes", "games")

	if err := os.MkdirAll(routesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	collidePath := filepath.Join(routesDir, c.Route.Name+".route.yaml")
	sentinel := "# hand-authored TRUSTED route — must not be clobbered\n"
	if err := os.WriteFile(collidePath, []byte(sentinel), 0o644); err != nil {
		t.Fatal(err)
	}

	_, _, err = Promote(c, routesDir, recipesDir, "james", "2026-09-16T00:00:00Z")
	if err == nil {
		t.Fatal("Promote should have errored on a destination route collision, but got nil")
	}
	if !strings.Contains(err.Error(), collidePath) {
		t.Errorf("error should name the colliding path %s, got: %v", collidePath, err)
	}

	body, readErr := os.ReadFile(collidePath)
	if readErr != nil {
		t.Fatalf("colliding route file vanished: %v", readErr)
	}
	if string(body) != sentinel {
		t.Errorf("colliding route file was clobbered: got %q, want %q", body, sentinel)
	}

	st, _ := os.ReadFile(filepath.Join(candDir, "candidate.status"))
	if strings.TrimSpace(string(st)) == "approved" {
		t.Error("candidate.status was flipped to approved despite the overwrite guard tripping")
	}
	if _, statErr := os.Stat(filepath.Join(recipesDir, "demo.yaml")); statErr == nil {
		t.Error("recipe should not have been written when the route destination collided")
	}
}

// TestPromoteGuardsAgainstDestRecipeOverwrite is the recipe-side counterpart:
// a pre-existing file at the destination recipe path must also block Promote
// and leave the pre-existing content untouched.
func TestPromoteGuardsAgainstDestRecipeOverwrite(t *testing.T) {
	root := t.TempDir()
	candDir := filepath.Join(root, "_candidates", "123")
	writeCandidate(t, candDir)
	c, err := Load(candDir)
	if err != nil {
		t.Fatal(err)
	}
	routesDir := filepath.Join(root, "routes")
	recipesDir := filepath.Join(root, "recipes", "games")

	if err := os.MkdirAll(recipesDir, 0o755); err != nil {
		t.Fatal(err)
	}
	collidePath := filepath.Join(recipesDir, c.Game+".yaml")
	sentinel := "id: demo\nnotes: |\n  hand-authored, already trusted.\nplatforms:\n  linux: {}\n"
	if err := os.WriteFile(collidePath, []byte(sentinel), 0o644); err != nil {
		t.Fatal(err)
	}

	_, _, err = Promote(c, routesDir, recipesDir, "james", "2026-09-16T00:00:00Z")
	if err == nil {
		t.Fatal("Promote should have errored on a destination recipe collision, but got nil")
	}
	if !strings.Contains(err.Error(), collidePath) {
		t.Errorf("error should name the colliding path %s, got: %v", collidePath, err)
	}

	body, readErr := os.ReadFile(collidePath)
	if readErr != nil {
		t.Fatalf("colliding recipe file vanished: %v", readErr)
	}
	if string(body) != sentinel {
		t.Errorf("colliding recipe file was clobbered: got %q, want %q", body, sentinel)
	}

	st, _ := os.ReadFile(filepath.Join(candDir, "candidate.status"))
	if strings.TrimSpace(string(st)) == "approved" {
		t.Error("candidate.status was flipped to approved despite the overwrite guard tripping")
	}
	if _, statErr := os.Stat(filepath.Join(routesDir, c.Route.Name+".route.yaml")); statErr == nil {
		t.Error("route should not have been written when the recipe destination collided")
	}
}

func TestPromoteBlocksPathTraversal(t *testing.T) {
	root := t.TempDir()
	candDir := filepath.Join(root, "_candidates", "traversal")

	// Write a candidate whose checkpoint reference tries to escape via ".."
	os.MkdirAll(candDir, 0o755)
	os.WriteFile(filepath.Join(candDir, "traversal-fixed.route.yaml"),
		[]byte("# AI-DISCOVERED CANDIDATE — NOT reviewed, NOT sealed.\nname: traversal-fixed\nsteps:\n  - btn:a\n  - capture:60\n"), 0o644)
	recipe := "id: traversal\nappid: \"777\"\nkind: fixed_route\nnotes: |\n  path traversal test\n" +
		"platforms:\n  linux:\n    process_name: \"Traversal.exe\"\n    route: traversal-fixed\n    save_parent: \"\"\n    curated_save: \"\"\n" +
		"    checkpoints:\n      - name: escape-scene\n        reference: ../escape.png\n        region: [0.2, 0.2, 0.8, 0.8]\n        threshold: 0.045\n        aspect: \"16:9\"\n        normalize_to: frame\n"
	os.WriteFile(filepath.Join(candDir, "traversal.yaml"), []byte(recipe), 0o644)
	os.WriteFile(filepath.Join(candDir, "candidate.status"), []byte("unreviewed\n"), 0o644)
	os.WriteFile(filepath.Join(candDir, "discovery.json"),
		[]byte(`{"model":"gemma","verdict":"gpu_bound","confidence":0.9,"neurons_used":4200,"reproducibility":"proven","checkpoint_threshold":0.045,"captured_at":"2026-09-16T00:00:00Z"}`), 0o644)
	// Create escape.png in candDir's parent to demonstrate the attack attempt.
	os.WriteFile(filepath.Join(root, "_candidates", "escape.png"), []byte("escape"), 0o644)

	c, err := Load(candDir)
	if err != nil {
		t.Fatal(err)
	}

	routesDir := filepath.Join(root, "routes")
	recipesDir := filepath.Join(root, "recipes", "games")
	_, _, err = Promote(c, routesDir, recipesDir, "james", "2026-09-16T00:00:00Z")
	if err == nil {
		t.Fatal("Promote should have returned an error for path traversal, but got nil")
	}
	if !strings.Contains(err.Error(), "path escapes") {
		t.Errorf("error should mention path escape, got: %v", err)
	}

	// Confirm no escape.png was created in recipesDir's parent directory.
	recipesParent := filepath.Dir(recipesDir)
	if _, err := os.Stat(filepath.Join(recipesParent, "escape.png")); err == nil {
		t.Error("escape.png should NOT exist in recipesDir's parent (traversal was blocked)")
	}
}
