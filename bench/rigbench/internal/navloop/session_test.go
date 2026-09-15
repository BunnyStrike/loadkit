package navloop

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/vision"
)

func TestRunSessionRunsGoalsInOrder(t *testing.T) {
	// G1 reached immediately (main_menu), then G3 reached immediately (gameplay).
	s := &scripted{classes: []vision.Classification{
		{Class: vision.ClassMainMenu, Confidence: 0.95},
		{Class: vision.ClassGameplay, Confidence: 0.95},
	}}
	tr := &Transcript{}
	clock := time.Unix(0, 0)
	out := RunSession(deps(s, 20000), []SubGoal{
		{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 5, ConfidenceFloor: 0.8},
		{Name: "G3", Target: vision.ClassGameplay, StepBudget: 5, ConfidenceFloor: 0.8},
	}, func() time.Time { return clock }, time.Hour, tr)
	if out.Status != "reached" || out.SubGoal != "G3" {
		t.Fatalf("out = %+v, want reached/G3", out)
	}
	if tr.StartedAt == "" {
		t.Error("StartedAt not set")
	}
}

func TestRunSessionStopsOnFirstFailure(t *testing.T) {
	// G1 gives up -> session stops, G3 never runs.
	s := &scripted{
		classes: []vision.Classification{{Class: vision.ClassUnknown, Confidence: 0.9}},
		actions: []vision.Action{{Kind: vision.ActionGiveUp}},
	}
	out := RunSession(deps(s, 20000), []SubGoal{
		{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 5, ConfidenceFloor: 0.8},
		{Name: "G3", Target: vision.ClassGameplay, StepBudget: 5, ConfidenceFloor: 0.8},
	}, func() time.Time { return time.Unix(0, 0) }, time.Hour, &Transcript{})
	if out.Status != "gave_up" || out.SubGoal != "G1" {
		t.Fatalf("out = %+v, want gave_up/G1", out)
	}
}

func TestRunSessionWallClockAborts(t *testing.T) {
	s := &scripted{classes: []vision.Classification{{Class: vision.ClassMainMenu, Confidence: 0.95}}}
	calls := 0
	now := func() time.Time { calls++; return time.Unix(int64(calls*100), 0) } // jumps 100s per call
	out := RunSession(deps(s, 20000), []SubGoal{
		{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 5, ConfidenceFloor: 0.8},
	}, now, 50*time.Second, &Transcript{})
	if out.Status != "aborted" || out.Reason != "wall-clock budget exceeded" {
		t.Fatalf("out = %+v, want aborted/wall-clock", out)
	}
}

func TestTranscriptSaveRoundTrip(t *testing.T) {
	p := filepath.Join(t.TempDir(), "sub", "session-transcript.json")
	tr := &Transcript{Game: "demo", PlanModel: "gemma", StartedAt: "T", Turns: []Turn{{SubGoal: "G1", Class: "main_menu", Confidence: 0.9}}}
	if err := tr.Save(p); err != nil {
		t.Fatalf("Save: %v", err)
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var got Transcript
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got.Game != "demo" || len(got.Turns) != 1 || got.Turns[0].Class != "main_menu" {
		t.Errorf("round-trip mismatch: %+v", got)
	}
}
