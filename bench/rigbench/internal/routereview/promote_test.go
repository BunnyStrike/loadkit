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
