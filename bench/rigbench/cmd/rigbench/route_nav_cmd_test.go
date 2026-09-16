package main

import (
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/vision"
)

// navScript drives classify/propose from sequences for the whole session.
type navScript struct {
	classes            []vision.Classification
	actions            []vision.Action
	ci, ai             int
	sent               []string
	launched, verified bool
}

func (s *navScript) classify(img []byte) (vision.Classification, int, error) {
	c := s.classes[min(s.ci, len(s.classes)-1)]
	s.ci++
	return c, 100, nil
}
func (s *navScript) propose(img []byte, tr, goal string) (vision.Action, int, error) {
	a := s.actions[min(s.ai, len(s.actions)-1)]
	s.ai++
	return a, 100, nil
}

// min is the Go 1.21+ builtin (module is go 1.25) — do not redefine it.

func TestRunNavSessionReachesGameplayInsideGuard(t *testing.T) {
	s := &navScript{classes: []vision.Classification{
		{Class: vision.ClassMainMenu, Confidence: 0.95}, // G1 reached
		{Class: vision.ClassGameplay, Confidence: 0.95}, // G3 reached
	}}
	var guardWrapped bool
	d := navDeps{
		LoopDeps: navloop.Deps{
			Capture:       func(label string) (string, error) { return label + ".png", nil },
			ReadImage:     func(p string) ([]byte, error) { return []byte(p), nil },
			Classify:      s.classify,
			Propose:       s.propose,
			Send:          func(steps string) error { s.sent = append(s.sent, steps); return nil },
			Sleep:         func(ms int) {},
			Budget:        vision.NewBudget(20000),
			DismissTokens: []string{"btn:b"},
			MaxStalls:     3,
		},
		Launch:          func() error { s.launched = true; return nil },
		VerifyIsolation: func() error { s.verified = true; return nil },
		LoadWaitMs:      0,
		Now:             func() time.Time { return time.Unix(0, 0) },
		Wall:            time.Hour,
		Goals: []navloop.SubGoal{
			{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 5, ConfidenceFloor: 0.8},
			{Name: "G3", Target: vision.ClassGameplay, StepBudget: 5, ConfidenceFloor: 0.8},
		},
		Guard: func(body func() error) error { guardWrapped = true; return body() },
	}
	tr := &navloop.Transcript{}
	out, cand := runNavSession("demo", "gemma", d, tr)
	if cand != nil {
		t.Errorf("cand = %+v, want nil (no Hunt configured)", cand)
	}
	if out.Status != "reached" || out.SubGoal != "G3" {
		t.Fatalf("out = %+v, want reached/G3", out)
	}
	if !guardWrapped || !s.launched || !s.verified {
		t.Fatalf("launch must run INSIDE the guard with isolation verified: guard=%v launched=%v verified=%v", guardWrapped, s.launched, s.verified)
	}
	if tr.Game != "demo" || tr.PlanModel != "gemma" {
		t.Errorf("transcript metadata = %+v", tr)
	}
}

func TestRunNavSessionAbortsWhenGuardRefuses(t *testing.T) {
	s := &navScript{classes: []vision.Classification{{Class: vision.ClassMainMenu, Confidence: 0.95}}}
	d := navDeps{
		LoopDeps: navloop.Deps{Budget: vision.NewBudget(20000)},
		Launch:   func() error { s.launched = true; return nil },
		Now:      func() time.Time { return time.Unix(0, 0) },
		Wall:     time.Hour,
		Goals:    []navloop.SubGoal{{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 5, ConfidenceFloor: 0.8}},
		Guard:    func(body func() error) error { return errFakeCloud }, // guard refuses; body never runs
	}
	out, _ := runNavSession("demo", "gemma", d, &navloop.Transcript{})
	if out.Status != "aborted" {
		t.Fatalf("out = %+v, want aborted", out)
	}
	if s.launched {
		t.Fatal("launch must not run when the guard refuses")
	}
}

var errFakeCloud = errFake("cloud refused")

type errFake string

func (e errFake) Error() string { return string(e) }
