package scenehunt

import (
	"testing"

	"github.com/bunnystrike/rigbench/internal/capbound"
	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/vision"
)

type sceneScript struct {
	actions []vision.Action
	ai      int
	base    []capbound.Sample
	pert    []capbound.Sample
	si      int
	sent    []string
}

func (s *sceneScript) propose(img []byte, tr, goal string) (vision.Action, int, error) {
	a := s.actions[min(s.ai, len(s.actions)-1)]
	s.ai++
	return a, 100, nil
}
func (s *sceneScript) sample(windowMs int) (capbound.Sample, error) {
	// base then perturbed on each mark; alternate from the two queues by call parity.
	if s.si%2 == 0 {
		v := s.base[min(s.si/2, len(s.base)-1)]
		s.si++
		return v, nil
	}
	v := s.pert[min(s.si/2, len(s.pert)-1)]
	s.si++
	return v, nil
}

// min is the Go 1.21+ builtin (module is go 1.25) — do not redefine it.

func deps(s *sceneScript) Deps {
	return Deps{
		Capture:        func(l string) (string, error) { return l + ".png", nil },
		ReadImage:      func(p string) ([]byte, error) { return []byte(p), nil },
		ProposeScene:   s.propose,
		Send:           func(steps string) error { s.sent = append(s.sent, steps); return nil },
		Sleep:          func(ms int) {},
		Sample:         s.sample,
		Budget:         vision.NewBudget(20000),
		CapConfig:      capbound.DefaultConfig(60),
		PerturbToken:   "axis:rx:0.7:500",
		SampleWindowMs: 4000,
		StepBudget:     20,
		MaxCandidates:  5,
	}
}

func hz(v float64) *float64 { return &v }

func TestHuntAcceptsGPUBoundCandidate(t *testing.T) {
	s := &sceneScript{
		actions: []vision.Action{
			{Kind: vision.ActionMoveCamera, Stick: "rx", Deflection: 0.5, DurationMs: 400, Prediction: "pan"},
			{Kind: vision.ActionMarkScene, Reasoning: "dense city"},
		},
		base: []capbound.Sample{{FPSAvg: 47, FPS1PctLow: 41, GPULoadMean: 98}},
		pert: []capbound.Sample{{FPSAvg: 41, GPULoadMean: 99}}, // fps drops -> gpu_bound
	}
	tr := &navloop.Transcript{}
	cand, out := Hunt(deps(s), tr)
	if out.Status != "reached" {
		t.Fatalf("out = %+v, want reached", out)
	}
	if cand == nil || cand.Verdict.Class != capbound.ClassGPUBound {
		t.Fatalf("candidate = %+v, want gpu_bound", cand)
	}
	// The move_camera before the mark must be recorded as a reach token.
	if len(cand.ReachTokens) != 1 || cand.ReachTokens[0] != "axis:rx:0.5:400" {
		t.Errorf("reach tokens = %v, want [axis:rx:0.5:400]", cand.ReachTokens)
	}
	// The perturbation token must have been sent.
	var sentPerturb bool
	for _, x := range s.sent {
		if x == "axis:rx:0.7:500" {
			sentPerturb = true
		}
	}
	if !sentPerturb {
		t.Errorf("perturbation token not sent; sent=%v", s.sent)
	}
}

func TestHuntRejectsCapBoundThenGivesUp(t *testing.T) {
	s := &sceneScript{
		actions: []vision.Action{
			{Kind: vision.ActionMarkScene, Reasoning: "looks busy"},
			{Kind: vision.ActionGiveUp, Reasoning: "everything is capped"},
		},
		base: []capbound.Sample{{FPSAvg: 60, GPULoadMean: 70, FrameCapHz: hz(60)}},
		pert: []capbound.Sample{{FPSAvg: 60, GPULoadMean: 71}}, // flat -> cap_bound
	}
	tr := &navloop.Transcript{}
	cand, out := Hunt(deps(s), tr)
	if out.Status != "gave_up" {
		t.Fatalf("out = %+v, want gave_up", out)
	}
	// The cap-bound near-miss is still returned so the human sees it.
	if cand == nil || cand.Verdict.Class != capbound.ClassCapBound {
		t.Fatalf("expected the cap_bound near-miss returned, got %+v", cand)
	}
}

// TestHuntReachTokensSyncAcrossRejectedMark covers the bug where the
// deterministic perturbation pan sent at a mark was never folded back into
// the running `reach` slice: after a REJECTED mark, the camera sits at the
// perturbed orientation, but a later candidate's ReachTokens would omit that
// pan and so would not actually re-reach it. Sequence: move_camera, mark
// (cap_bound, rejected — perturbation sent), move_camera, mark (gpu_bound,
// accepted). The accepted candidate's ReachTokens must include, in order,
// the first move_camera token, the first mark's PerturbToken, and the second
// move_camera token — the full path back to the accepted vantage.
func TestHuntReachTokensSyncAcrossRejectedMark(t *testing.T) {
	s := &sceneScript{
		actions: []vision.Action{
			{Kind: vision.ActionMoveCamera, Stick: "rx", Deflection: 0.5, DurationMs: 400, Prediction: "pan"},
			{Kind: vision.ActionMarkScene, Reasoning: "looks busy"},
			{Kind: vision.ActionMoveCamera, Stick: "ry", Deflection: 0.3, DurationMs: 300, Prediction: "pan more"},
			{Kind: vision.ActionMarkScene, Reasoning: "dense city"},
		},
		base: []capbound.Sample{
			{FPSAvg: 60, GPULoadMean: 70, FrameCapHz: hz(60)}, // 1st mark base: flat-at-cap
			{FPSAvg: 47, FPS1PctLow: 41, GPULoadMean: 98},     // 2nd mark base: fps-drop setup
		},
		pert: []capbound.Sample{
			{FPSAvg: 60, GPULoadMean: 71}, // 1st mark perturbed: flat -> cap_bound (rejected)
			{FPSAvg: 41, GPULoadMean: 99}, // 2nd mark perturbed: fps drops -> gpu_bound (accepted)
		},
	}
	tr := &navloop.Transcript{}
	cand, out := Hunt(deps(s), tr)
	if out.Status != "reached" {
		t.Fatalf("out = %+v, want reached", out)
	}
	if cand == nil || cand.Verdict.Class != capbound.ClassGPUBound {
		t.Fatalf("candidate = %+v, want gpu_bound", cand)
	}
	want := []string{"axis:rx:0.5:400", "axis:rx:0.7:500", "axis:ry:0.3:300"}
	if len(cand.ReachTokens) != len(want) {
		t.Fatalf("reach tokens = %v, want %v", cand.ReachTokens, want)
	}
	for i, tok := range want {
		if cand.ReachTokens[i] != tok {
			t.Errorf("reach tokens = %v, want %v", cand.ReachTokens, want)
			break
		}
	}
}

func TestHuntStepBudgetAborts(t *testing.T) {
	s := &sceneScript{
		actions: []vision.Action{{Kind: vision.ActionMoveCamera, Stick: "rx", Deflection: 0.3, DurationMs: 200, Prediction: "pan"}},
		base:    []capbound.Sample{{FPSAvg: 60, GPULoadMean: 50}},
		pert:    []capbound.Sample{{FPSAvg: 60, GPULoadMean: 50}},
	}
	d := deps(s)
	d.StepBudget = 3
	_, out := Hunt(d, &navloop.Transcript{})
	if out.Status != "aborted" || out.Reason != "step budget exhausted" {
		t.Fatalf("out = %+v, want aborted/step budget exhausted", out)
	}
}

func TestHuntUnexpectedKindStalls(t *testing.T) {
	s := &sceneScript{
		// Return an unexpected kind (from nav vocabulary, not scene vocabulary) that should stall.
		actions: []vision.Action{{Kind: "press", Reasoning: "oops"}},
		base:    []capbound.Sample{{FPSAvg: 60, GPULoadMean: 50}},
		pert:    []capbound.Sample{{FPSAvg: 60, GPULoadMean: 50}},
	}
	d := deps(s)
	d.StepBudget = 3
	tr := &navloop.Transcript{}
	_, out := Hunt(d, tr)
	// The unexpected kind should stall (burn steps) until step budget is exhausted.
	if out.Status != "aborted" || out.Reason != "step budget exhausted" {
		t.Fatalf("out = %+v, want aborted/step budget exhausted", out)
	}
	// Verify at least one turn was recorded with the unexpected-kind note (before budget exhaustion).
	if len(tr.Turns) == 0 {
		t.Fatalf("expected at least one turn recorded, got %d", len(tr.Turns))
	}
	var foundUnexpectedKind bool
	for _, turn := range tr.Turns {
		if contains(turn.Note, "unexpected action kind") {
			foundUnexpectedKind = true
			break
		}
	}
	if !foundUnexpectedKind {
		t.Errorf("no turn with 'unexpected action kind' note found; turns: %+v", tr.Turns)
	}
}

func contains(s, substr string) bool {
	for i := 0; i < len(s)-len(substr)+1; i++ {
		if s[i:i+len(substr)] == substr {
			return true
		}
	}
	return false
}
