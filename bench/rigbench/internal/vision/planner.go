package vision

import (
	"encoding/json"
	"errors"
	"fmt"
)

// ActionKind is the planner's action vocabulary for the navigation loop.
// Slice 2 needs only press/wait/give_up; move_camera/declare_checkpoint/
// mark_scene_candidate arrive in later slices.
type ActionKind string

const (
	ActionPress  ActionKind = "press"
	ActionWait   ActionKind = "wait"
	ActionGiveUp ActionKind = "give_up"
)

// Action is one planner turn's typed proposal. Token is an input step token
// (btn:a, key:enter, …) for press; WaitMs for wait. Prediction is what the
// planner expects the screen to become, which the loop uses to spot a stall.
type Action struct {
	Kind       ActionKind
	Token      string
	WaitMs     int
	Reasoning  string
	Prediction string
	Confidence float64
}

// ErrBadAction reports an unknown action kind — the loop treats it as a stall
// (re-prompt), never sends garbage input.
var ErrBadAction = errors.New("vision: planner returned an unknown action kind")

// maxProposeWaitMs bounds a proposed wait action. RunSubGoal's d.Sleep(act.WaitMs)
// runs mid-sub-goal, where the wall-clock isn't re-checked — a hallucinated
// wait_ms (or a negative one) must not be able to sleep the loop for minutes
// or days. A legitimate long load just re-grounds across several capped waits.
const maxProposeWaitMs = 15000

const proposeSchema = `{"type":"object","properties":{
"kind":{"type":"string","enum":["press","wait","give_up"]},
"token":{"type":"string"},"wait_ms":{"type":"integer"},
"reasoning":{"type":"string"},"prediction":{"type":"string"},
"confidence":{"type":"number"}},"required":["kind","confidence"]}`

// Propose asks the planner for ONE next action toward goal, given the current
// screenshot and a short text summary of prior turns. Returns neurons spent
// even on a parse/validation error so the loop's budget stays accurate.
func (r *Reader) Propose(imagePNG []byte, transcript, goal string) (Action, int, error) {
	tools := []Tool{{
		Name:        "propose_action",
		Description: "Propose the single next input action toward the goal. Use press with an input token (e.g. btn:a, key:enter, key:down) to drive a menu, wait with wait_ms while a screen loads, or give_up if stuck. Include a prediction of what the screen will become and your confidence 0..1.",
		Parameters:  json.RawMessage(proposeSchema),
	}}
	sys := "You navigate a video game's menus by proposing one input action at a time. Call propose_action exactly once. You are given the current screen, a summary of what you have already tried, and the goal."
	user := fmt.Sprintf("Goal: %s\nProgress so far:\n%s\nPropose the next action.", goal, transcript)
	res, err := r.R.Run(r.PlanModel, imagePNG, sys, user, tools)
	if err != nil {
		return Action{}, 0, err
	}
	var a struct {
		Kind       string  `json:"kind"`
		Token      string  `json:"token"`
		WaitMs     int     `json:"wait_ms"`
		Reasoning  string  `json:"reasoning"`
		Prediction string  `json:"prediction"`
		Confidence float64 `json:"confidence"`
	}
	if err := json.Unmarshal(res.Arguments, &a); err != nil {
		return Action{}, res.Neurons, fmt.Errorf("vision: propose args: %w", err)
	}
	kind := ActionKind(a.Kind)
	if kind != ActionPress && kind != ActionWait && kind != ActionGiveUp {
		return Action{}, res.Neurons, fmt.Errorf("%w: %q", ErrBadAction, a.Kind)
	}
	waitMs := a.WaitMs
	if waitMs < 0 {
		waitMs = 0
	} else if waitMs > maxProposeWaitMs {
		waitMs = maxProposeWaitMs
	}
	return Action{Kind: kind, Token: a.Token, WaitMs: waitMs, Reasoning: a.Reasoning, Prediction: a.Prediction, Confidence: a.Confidence}, res.Neurons, nil
}
