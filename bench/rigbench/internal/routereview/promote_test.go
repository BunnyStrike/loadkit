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
	_ = recipePath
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
