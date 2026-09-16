package routeauthor

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
)

func sampleEmit(dir string) EmitOptions {
	return EmitOptions{
		Dir: dir, Game: "demo", AppID: "123", Model: "gemma", ProcessName: "Demo.exe",
		SaveParent: "{prefix}/saves/demo", CuratedSave: "cache/demo-benchmark",
		Route: route.Route{Name: "demo-fixed", Steps: []route.Step{
			{Token: "btn:a"}, {Token: "wait:2500"},
			{Token: "expect:demo-scene", OnFail: []string{"wait:5000"}, Retries: 3},
			{Token: "capture:60"},
		}},
		Checkpoint:      gamerecipe.Checkpoint{Name: "demo-scene", Reference: "demo-scene.png", Region: [4]float64{0.2, 0.2, 0.8, 0.8}, Threshold: 0.045, Aspect: "16:9", NormalizeTo: "frame"},
		Reproducibility: "proven", Verdict: "gpu_bound", Confidence: 0.9, NeuronsUsed: 4200, CapturedAt: "2026-09-16T00:00:00Z",
	}
}

func TestEmitCandidateWritesParseableRouteAndRecipe(t *testing.T) {
	dir := t.TempDir()
	if err := EmitCandidate(sampleEmit(dir)); err != nil {
		t.Fatalf("EmitCandidate: %v", err)
	}
	// route.yaml parses and has exactly one capture + a valid expect.
	rt, err := route.Load(filepath.Join(dir, "demo-fixed.route.yaml"))
	if err != nil {
		t.Fatalf("route.Load: %v", err)
	}
	if _, _, err := route.SingleCapture(rt.Steps); err != nil {
		t.Errorf("emitted route has no single capture: %v", err)
	}
	// The provenance header is present and comes before name:.
	b, _ := os.ReadFile(filepath.Join(dir, "demo-fixed.route.yaml"))
	body := string(b)
	if !strings.Contains(body, "AI-DISCOVERED CANDIDATE") {
		t.Error("route.yaml missing AI-DISCOVERED provenance header")
	}
	headerIdx := strings.Index(body, "AI-DISCOVERED CANDIDATE")
	nameIdx := strings.Index(body, "name:")
	if headerIdx == -1 || nameIdx == -1 || headerIdx >= nameIdx {
		t.Error("route.yaml header must appear before name:")
	}
	// recipe parses as kind: fixed_route with the checkpoint wired.
	recipes, err := gamerecipe.Load(dir)
	if err != nil {
		t.Fatalf("gamerecipe.Load: %v", err)
	}
	g, ok := recipes["demo"]
	if !ok {
		t.Fatalf("recipe 'demo' not loaded; got %v keys", len(recipes))
	}
	if g.Kind != gamerecipe.KindFixedRoute {
		t.Errorf("Kind = %q, want fixed_route", g.Kind)
	}
	plat, ok := g.Platforms["linux"]
	if !ok || plat.Route != "demo-fixed" || len(plat.Checkpoints) != 1 || plat.Checkpoints[0].Name != "demo-scene" {
		t.Errorf("platform/checkpoint wiring wrong: %+v", plat)
	}
	// candidate.status is unreviewed.
	st, _ := os.ReadFile(filepath.Join(dir, "candidate.status"))
	if strings.TrimSpace(string(st)) != "unreviewed" {
		t.Errorf("candidate.status = %q, want unreviewed", st)
	}
}
