package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capbound"
	"github.com/bunnystrike/rigbench/internal/capmap"
	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/scenehunt"
)

// parseSceneReport re-reads a sceneReport written by sceneReport.Save, for
// tests that only need to confirm the round trip parses, not inspect fields.
func parseSceneReport(path string) (sceneReport, error) {
	var r sceneReport
	b, err := os.ReadFile(path)
	if err != nil {
		return r, err
	}
	err = json.Unmarshal(b, &r)
	return r, err
}

// writeCapArtifact writes a minimal capmap.GameCapabilities artifact with a
// critical "V-Sync" setting set to "On", for capConfigFromArtifact tests.
func writeCapArtifact(t *testing.T, path string) {
	t.Helper()
	g := capmap.GameCapabilities{
		AppID:   "123",
		BuildID: "b1",
		Settings: []capmap.Setting{
			{Name: "V-Sync", Current: "On", Critical: true, Status: capmap.StatusConfirmed},
		},
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := g.Save(path); err != nil {
		t.Fatalf("writeCapArtifact Save: %v", err)
	}
}

func TestSceneReportSaveRoundTrip(t *testing.T) {
	p := filepath.Join(t.TempDir(), "s", "scene-candidate.json")
	r := sceneReport{
		Game:     "demo",
		Accepted: true,
		Candidate: &scenehunt.SceneCandidate{
			ReachTokens: []string{"axis:rx:0.5:400"},
			Base:        capbound.Sample{FPSAvg: 47, GPULoadMean: 98},
			Verdict:     capbound.Verdict{Class: capbound.ClassGPUBound, Confidence: 0.9, Reasons: []string{"fps dropped on perturb"}},
		},
		Outcome: navloop.Outcome{Status: "reached", SubGoal: "G4"},
	}
	if err := r.Save(p); err != nil {
		t.Fatalf("Save: %v", err)
	}
	if _, err := parseSceneReport(p); err != nil {
		t.Fatalf("re-read: %v", err)
	}
}

func TestCapConfigFromArtifactReadsVSync(t *testing.T) {
	// Write a minimal capabilities artifact with VSync ON and read it back into a Config.
	dir := t.TempDir()
	path := filepath.Join(dir, "123-b1.yaml")
	writeCapArtifact(t, path) // helper below writes a capmap.GameCapabilities with a critical "V-Sync"="On"
	cfg := capConfigFromArtifact(path, 60)
	if !cfg.ConfigVSync {
		t.Errorf("expected ConfigVSync true from artifact, got %+v", cfg)
	}
	if cfg.RefreshHz != 60 {
		t.Errorf("RefreshHz = %d, want 60", cfg.RefreshHz)
	}
}
