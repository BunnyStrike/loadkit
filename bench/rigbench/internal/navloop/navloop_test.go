package navloop

import (
	"testing"

	"github.com/bunnystrike/rigbench/internal/vision"
)

// scripted drives Classify/Propose from fixed sequences; each call pops one.
type scripted struct {
	classes []vision.Classification
	actions []vision.Action
	ci, ai  int
	sent    []string
	slept   int
}

func (s *scripted) classify(img []byte) (vision.Classification, int, error) {
	c := s.classes[min(s.ci, len(s.classes)-1)]
	s.ci++
	return c, 100, nil
}
func (s *scripted) propose(img []byte, tr, goal string) (vision.Action, int, error) {
	a := s.actions[min(s.ai, len(s.actions)-1)]
	s.ai++
	return a, 200, nil
}

// min is the Go 1.21+ builtin (module is go 1.25) — do not redefine it.

func deps(s *scripted, budget int) Deps {
	return Deps{
		Capture:       func(label string) (string, error) { return label + ".png", nil },
		ReadImage:     func(p string) ([]byte, error) { return []byte(p), nil },
		Classify:      s.classify,
		Propose:       s.propose,
		Send:          func(steps string) error { s.sent = append(s.sent, steps); return nil },
		Sleep:         func(ms int) { s.slept += ms },
		Budget:        vision.NewBudget(budget),
		DismissTokens: []string{"btn:b", "key:esc"},
		MaxStalls:     2,
	}
}

func TestRunSubGoalReachesTargetImmediately(t *testing.T) {
	s := &scripted{classes: []vision.Classification{{Class: vision.ClassMainMenu, Confidence: 0.95}}}
	tr := &Transcript{}
	out := RunSubGoal(deps(s, 20000), SubGoal{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 10, ConfidenceFloor: 0.8}, tr)
	if out.Status != "reached" {
		t.Fatalf("out = %+v, want reached", out)
	}
	if len(s.sent) != 0 {
		t.Errorf("already at target — should send no input, sent %v", s.sent)
	}
}

func TestRunSubGoalDrivesThenReaches(t *testing.T) {
	s := &scripted{
		classes: []vision.Classification{
			{Class: vision.ClassUnknown, Confidence: 0.9},   // turn 1: not there, press
			{Class: vision.ClassMainMenu, Confidence: 0.95}, // turn 2: reached
		},
		actions: []vision.Action{{Kind: vision.ActionPress, Token: "btn:a", Prediction: "main_menu"}},
	}
	tr := &Transcript{}
	out := RunSubGoal(deps(s, 20000), SubGoal{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 10, ConfidenceFloor: 0.8}, tr)
	if out.Status != "reached" {
		t.Fatalf("out = %+v, want reached", out)
	}
	if len(s.sent) != 1 || s.sent[0] != "btn:a" {
		t.Errorf("sent = %v, want [btn:a]", s.sent)
	}
	if len(tr.Turns) < 1 {
		t.Error("transcript should record the driving turn")
	}
}

func TestRunSubGoalGiveUp(t *testing.T) {
	s := &scripted{
		classes: []vision.Classification{{Class: vision.ClassUnknown, Confidence: 0.9}},
		actions: []vision.Action{{Kind: vision.ActionGiveUp, Reasoning: "no idea"}},
	}
	out := RunSubGoal(deps(s, 20000), SubGoal{Name: "G3", Target: vision.ClassGameplay, StepBudget: 10, ConfidenceFloor: 0.8}, &Transcript{})
	if out.Status != "gave_up" {
		t.Fatalf("out = %+v, want gave_up", out)
	}
}

func TestRunSubGoalStepBudgetAborts(t *testing.T) {
	// Never reaches target; presses forever until the step budget trips.
	s := &scripted{
		classes: []vision.Classification{{Class: vision.ClassUnknown, Confidence: 0.9}},
		actions: []vision.Action{{Kind: vision.ActionPress, Token: "key:down", Prediction: "main_menu"}},
	}
	out := RunSubGoal(deps(s, 20000), SubGoal{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 3, ConfidenceFloor: 0.8}, &Transcript{})
	if out.Status != "aborted" || out.Reason != "step budget exhausted" {
		t.Fatalf("out = %+v, want aborted/step budget exhausted", out)
	}
}

func TestRunSubGoalNeuronBudgetAborts(t *testing.T) {
	s := &scripted{
		classes: []vision.Classification{{Class: vision.ClassUnknown, Confidence: 0.9}},
		actions: []vision.Action{{Kind: vision.ActionPress, Token: "btn:a", Prediction: "x"}},
	}
	// Budget 150 < first classify (100) + propose (200): trips mid-turn.
	tr := &Transcript{}
	out := RunSubGoal(deps(s, 150), SubGoal{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 99, ConfidenceFloor: 0.8}, tr)
	if out.Status != "aborted" || out.Reason != "neuron budget exceeded" {
		t.Fatalf("out = %+v, want aborted/neuron budget exceeded", out)
	}
	// Verify transcript records the abort: should have at least one turn with a note mentioning the budget.
	if len(tr.Turns) == 0 {
		t.Error("transcript should record a turn on budget abort")
	} else {
		lastTurn := tr.Turns[len(tr.Turns)-1]
		if lastTurn.Note != "neuron budget exceeded" {
			t.Errorf("last turn note = %q, want 'neuron budget exceeded'", lastTurn.Note)
		}
	}
}

func TestRunSubGoalModalTriggersRecover(t *testing.T) {
	// A modal on turn 1 -> RECOVER sends a dismiss token; then main_menu -> reached.
	s := &scripted{
		classes: []vision.Classification{
			{Class: vision.ClassModal, Confidence: 0.9},
			{Class: vision.ClassMainMenu, Confidence: 0.95},
		},
	}
	out := RunSubGoal(deps(s, 20000), SubGoal{Name: "G1", Target: vision.ClassMainMenu, StepBudget: 10, ConfidenceFloor: 0.8}, &Transcript{})
	if out.Status != "reached" {
		t.Fatalf("out = %+v, want reached", out)
	}
	if len(s.sent) != 1 || s.sent[0] != "btn:b" {
		t.Errorf("recover should send the first dismiss token, sent %v", s.sent)
	}
}
