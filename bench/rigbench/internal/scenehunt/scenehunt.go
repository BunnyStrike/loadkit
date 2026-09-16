// Package scenehunt is the pure G4 engine: from a gameplay state, drive the
// camera to find a demanding, static-holdable vantage and classify it GPU-bound
// vs cap-bound. The planner proposes exploration (move_camera) and flags a
// candidate (mark_scene_candidate); at a mark, the engine samples fps+gpu_load,
// performs a deterministic perturbation pan, samples again, and asks capbound.
// All I/O is injected; bounded on step/neuron/candidate budgets.
package scenehunt

import (
	"fmt"

	"github.com/bunnystrike/rigbench/internal/capbound"
	"github.com/bunnystrike/rigbench/internal/navloop"
	"github.com/bunnystrike/rigbench/internal/vision"
)

// SceneCandidate is a marked vantage with its samples and verdict. ReachTokens
// are the move_camera tokens sent since the hunt began, i.e. how to re-reach it.
type SceneCandidate struct {
	ReachTokens []string
	Base        capbound.Sample
	Perturbed   *capbound.Sample
	Verdict     capbound.Verdict
	Shot        string
}

type Deps struct {
	Capture        func(label string) (string, error)
	ReadImage      func(path string) ([]byte, error)
	ProposeScene   func(img []byte, transcript, goal string) (vision.Action, int, error)
	Send           func(steps string) error
	Sleep          func(ms int)
	Sample         func(windowMs int) (capbound.Sample, error)
	Budget         *vision.Budget
	CapConfig      capbound.Config
	PerturbToken   string
	SampleWindowMs int
	StepBudget     int
	MaxCandidates  int
}

const goal = "find a demanding, hold-still GPU-bound vantage"

// Hunt drives the scene search. It returns the first GPU-bound candidate with
// Outcome "reached"; on give_up/abort it returns the best (highest-confidence
// non-gpu_bound) candidate seen so the human sees the closest miss, or nil.
func Hunt(d Deps, tr *navloop.Transcript) (*SceneCandidate, navloop.Outcome) {
	var reach []string
	var best *SceneCandidate
	steps := 0
	marks := 0

	keepBest := func(c *SceneCandidate) {
		if best == nil || c.Verdict.Confidence > best.Verdict.Confidence {
			best = c
		}
	}

	for {
		shot, err := d.Capture("G4")
		if err != nil {
			return best, navloop.Outcome{Status: "aborted", SubGoal: "G4", Reason: fmt.Sprintf("capture: %v", err)}
		}
		img, err := d.ReadImage(shot)
		if err != nil {
			return best, navloop.Outcome{Status: "aborted", SubGoal: "G4", Reason: fmt.Sprintf("read shot: %v", err)}
		}
		if steps >= d.StepBudget {
			tr.Turns = append(tr.Turns, navloop.Turn{SubGoal: "G4", Shot: shot, Note: "step budget exhausted"})
			return best, navloop.Outcome{Status: "aborted", SubGoal: "G4", Reason: "step budget exhausted"}
		}

		act, neurons, perr := d.ProposeScene(img, navloopSummary(tr), goal)
		if berr := d.Budget.Add(neurons); berr != nil {
			tr.Turns = append(tr.Turns, navloop.Turn{SubGoal: "G4", Shot: shot, Note: "neuron budget exceeded"})
			return best, navloop.Outcome{Status: "aborted", SubGoal: "G4", Reason: "neuron budget exceeded"}
		}
		if perr != nil {
			// A bad/unparseable scene action is a stall: re-observe (bounded by StepBudget).
			tr.Turns = append(tr.Turns, navloop.Turn{SubGoal: "G4", Shot: shot, Neurons: neurons, Note: fmt.Sprintf("planner error: %v", perr)})
			steps++
			continue
		}

		turn := navloop.Turn{SubGoal: "G4", Shot: shot, Reasoning: act.Reasoning, Prediction: act.Prediction, Neurons: neurons}

		switch act.Kind {
		case vision.ActionGiveUp:
			turn.Action = "give_up"
			turn.Note = act.Reasoning
			tr.Turns = append(tr.Turns, turn)
			return best, navloop.Outcome{Status: "gave_up", SubGoal: "G4", Reason: act.Reasoning}

		case vision.ActionMoveCamera:
			token := fmt.Sprintf("axis:%s:%s:%d", act.Stick, trimFloat(act.Deflection), act.DurationMs)
			turn.Action = token
			if err := d.Send(token); err != nil {
				turn.Note = fmt.Sprintf("send error: %v", err)
				tr.Turns = append(tr.Turns, turn)
				return best, navloop.Outcome{Status: "aborted", SubGoal: "G4", Reason: fmt.Sprintf("send %q: %v", token, err)}
			}
			reach = append(reach, token)
			tr.Turns = append(tr.Turns, turn)
			steps++

		case vision.ActionMarkScene:
			base, err := d.Sample(d.SampleWindowMs)
			if err != nil {
				turn.Note = fmt.Sprintf("sample error: %v", err)
				tr.Turns = append(tr.Turns, turn)
				return best, navloop.Outcome{Status: "aborted", SubGoal: "G4", Reason: fmt.Sprintf("sample: %v", err)}
			}
			// Deterministic perturbation: pan to a heavier composition, re-sample.
			// The accepted/rejected candidate's ReachTokens is snapshotted from
			// `reach` BEFORE the perturbation is appended below: you re-reach a
			// marked vantage by replaying reach up to (not including) the pan.
			var perturbed *capbound.Sample
			perturbSent := false
			if err := d.Send(d.PerturbToken); err == nil {
				perturbSent = true
				d.Sleep(d.SampleWindowMs)
				if p, err := d.Sample(d.SampleWindowMs); err == nil {
					perturbed = &p
				}
			}
			v := capbound.Classify(base, perturbed, d.CapConfig)
			cand := &SceneCandidate{ReachTokens: append([]string{}, reach...), Base: base, Perturbed: perturbed, Verdict: v, Shot: shot}
			// The pan physically moved the camera and does not auto-return, so
			// sync `reach` with the actual camera state for later candidates —
			// but only if it was actually sent (guard matches the sample path above).
			if perturbSent {
				reach = append(reach, d.PerturbToken)
			}
			turn.Action = "mark_scene_candidate"
			turn.Note = fmt.Sprintf("verdict %s (%.2f): %v", v.Class, v.Confidence, v.Reasons)
			tr.Turns = append(tr.Turns, turn)
			marks++
			if v.Class == capbound.ClassGPUBound {
				return cand, navloop.Outcome{Status: "reached", SubGoal: "G4"}
			}
			keepBest(cand)
			if marks >= d.MaxCandidates {
				return best, navloop.Outcome{Status: "aborted", SubGoal: "G4", Reason: "candidate budget exhausted without a GPU-bound vantage"}
			}
			steps++

		default:
			// Unexpected action kind is a stall: re-observe (bounded by StepBudget).
			turn.Note = fmt.Sprintf("unexpected action kind %q; re-observing", act.Kind)
			tr.Turns = append(tr.Turns, turn)
			steps++
		}
	}
}

// trimFloat renders a deflection like 0.5 without a trailing ".000000".
func trimFloat(f float64) string { return fmt.Sprintf("%g", f) }

// navloopSummary renders a compact recent-turn summary for the planner.
func navloopSummary(tr *navloop.Transcript) string {
	n := 6
	start := 0
	if len(tr.Turns) > n {
		start = len(tr.Turns) - n
	}
	s := ""
	for i := start; i < len(tr.Turns); i++ {
		t := tr.Turns[i]
		s += fmt.Sprintf("- %s: %s\n", orNone(t.Action), t.Note)
	}
	if s == "" {
		return "(nothing yet)"
	}
	return s
}

func orNone(s string) string {
	if s == "" {
		return "(observe)"
	}
	return s
}
