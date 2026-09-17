package routereview

import (
	"os"
	"path/filepath"
	"testing"
)

// writeCandidate writes a minimal valid candidate dir (route + recipe + status + discovery).
func writeCandidate(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	route := "# AI-DISCOVERED CANDIDATE — NOT reviewed, NOT sealed.\n" +
		"name: demo-fixed\nsteps:\n  - btn:a\n  - expect: demo-scene\n    on_fail: [wait:5000]\n    retries: 3\n  - capture:60\n"
	// Notes block mirrors the literal text internal/routeauthor/emit.go emits
	// (recipeYAML), so tests exercise the real "NOT reviewed." provenance
	// marker and the operator checklist that must survive promotion.
	recipe := "id: demo\nappid: \"123\"\nkind: fixed_route\nnotes: |\n" +
		"  AI-DISCOVERED CANDIDATE — model gemma, 2026-09-16T00:00:00Z. Verdict: gpu_bound. Reproducibility: proven.\n" +
		"  NOT reviewed. Human MUST verify the scene is GPU-bound, the checkpoint is scene-unique,\n" +
		"  and there is no RNG in view before this recipe is trusted.\n" +
		"\n" +
		"  OPERATOR SETUP (one-time, before the first run):\n" +
		"  1. AI-DISCOVERED — verify: MangoHud launch options are armed for this game.\n" +
		"  2. AI-DISCOVERED — verify: process_name, save_parent, and curated_save below\n" +
		"     match the installed game; curate the benchmark save if curated_save is a stub.\n" +
		"platforms:\n  linux:\n    process_name: \"Demo.exe\"\n    route: demo-fixed\n    save_parent: \"\"\n    curated_save: \"\"\n" +
		"    checkpoints:\n      - name: demo-scene\n        reference: demo-scene.png\n        region: [0.2, 0.2, 0.8, 0.8]\n        threshold: 0.045\n        aspect: \"16:9\"\n        normalize_to: frame\n"
	must := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	must("demo-fixed.route.yaml", route)
	must("demo.yaml", recipe)
	must("demo-scene.png", "PNGDATA")
	must("candidate.status", "unreviewed\n")
	must("discovery.json", `{"model":"gemma","verdict":"gpu_bound","confidence":0.9,"neurons_used":4200,"reproducibility":"proven","checkpoint_threshold":0.045,"captured_at":"2026-09-16T00:00:00Z"}`)
}

func TestLoadAssemblesCandidate(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "123")
	writeCandidate(t, dir)
	c, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if c.Game != "demo" || c.Status != "unreviewed" {
		t.Errorf("c = game %q status %q", c.Game, c.Status)
	}
	if c.Route.Name != "demo-fixed" {
		t.Errorf("route name %q", c.Route.Name)
	}
	if c.Recipe.Kind != "fixed_route" {
		t.Errorf("recipe kind %q", c.Recipe.Kind)
	}
	if c.Discovery.Verdict != "gpu_bound" || c.Discovery.Reproducibility != "proven" {
		t.Errorf("discovery = %+v", c.Discovery)
	}
}

func TestLoadErrorsOnMalformedCandidate(t *testing.T) {
	// Missing a required file: a candidate without discovery.json must not load.
	missing := filepath.Join(t.TempDir(), "123")
	writeCandidate(t, missing)
	if err := os.Remove(filepath.Join(missing, "discovery.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(missing); err == nil {
		t.Error("Load must error when discovery.json is missing")
	}

	// Wrong recipe count: a dir with no recipe at all must not load.
	empty := t.TempDir()
	if _, err := Load(empty); err == nil {
		t.Error("Load must error when the dir holds no recipe")
	}

	// Two recipes: the gate loads exactly one candidate, never an ambiguous dir.
	two := filepath.Join(t.TempDir(), "123")
	writeCandidate(t, two)
	second := "id: other\nappid: \"456\"\nkind: fixed_route\nnotes: |\n  second recipe\n" +
		"platforms:\n  linux:\n    process_name: \"Other.exe\"\n    route: demo-fixed\n"
	if err := os.WriteFile(filepath.Join(two, "other.yaml"), []byte(second), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(two); err == nil {
		t.Error("Load must error when the dir holds more than one recipe")
	}
}

func TestChecklistAndApprovable(t *testing.T) {
	items := Checklist()
	if len(items) != 5 {
		t.Fatalf("checklist has %d items, want 5", len(items))
	}
	if Approvable(items) {
		t.Error("a fresh (all-unconfirmed) checklist must NOT be approvable")
	}
	for i := range items {
		items[i].Confirmed = true
	}
	if !Approvable(items) {
		t.Error("all-confirmed checklist must be approvable")
	}
	items[2].Confirmed = false
	if Approvable(items) {
		t.Error("a single unconfirmed item must block approval")
	}
}

func TestWriteReviewRoundTrip(t *testing.T) {
	dir := t.TempDir()
	r := Review{Reviewer: "james", Decision: "approved", At: "2026-09-16T00:00:00Z", Items: Checklist()}
	if err := WriteReview(dir, r); err != nil {
		t.Fatalf("WriteReview: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "review.json")); err != nil {
		t.Errorf("review.json not written: %v", err)
	}
}
