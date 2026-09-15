// Package navloop is the pure observe→plan→act→verify navigation engine for
// AI route authoring. It re-grounds on a fresh screenshot every turn (one
// classify + one plan call), detects sub-goal completion from the screen
// classification, tracks stalls, RECOVERs from modals, and honors step and
// neuron budgets. All I/O (screenshot, vision, input, sleep) is injected via
// Deps so the engine is unit-tested with fakes and carries no device code.
package navloop

import (
	"errors"
	"fmt"
	"strings"

	"github.com/bunnystrike/rigbench/internal/vision"
)

// SubGoal is one bounded navigation objective: drive the screen until Classify
// reports Target at or above ConfidenceFloor, within StepBudget acted turns.
type SubGoal struct {
	Name            string
	Target          vision.ScreenClass
	StepBudget      int
	ConfidenceFloor float64
}

// Turn is one transcript entry (auditable record of a single loop iteration).
type Turn struct {
	SubGoal       string  `json:"sub_goal" yaml:"sub_goal"`
	Shot          string  `json:"shot" yaml:"shot"`
	Class         string  `json:"class" yaml:"class"`
	Confidence    float64 `json:"confidence" yaml:"confidence"`
	Reasoning     string  `json:"reasoning,omitempty" yaml:"reasoning,omitempty"`
	Action        string  `json:"action,omitempty" yaml:"action,omitempty"`
	Prediction    string  `json:"prediction,omitempty" yaml:"prediction,omitempty"`
	ScreenChanged bool    `json:"screen_changed" yaml:"screen_changed"`
	Neurons       int     `json:"neurons" yaml:"neurons"`
	Note          string  `json:"note,omitempty" yaml:"note,omitempty"`
}

// Transcript is the full turn-by-turn record of a nav session.
type Transcript struct {
	Game      string `json:"game" yaml:"game"`
	PlanModel string `json:"plan_model" yaml:"plan_model"`
	StartedAt string `json:"started_at" yaml:"started_at"`
	Turns     []Turn `json:"turns" yaml:"turns"`
}

// Outcome is a sub-goal's terminal result. Status is one of "reached",
// "gave_up", "aborted".
type Outcome struct {
	Status  string
	SubGoal string
	Reason  string
}

// Deps injects everything the pure loop needs. Budget is shared across a
// whole session (Task 3). Sleep/Send are no-ops-friendly in tests.
type Deps struct {
	Capture       func(label string) (string, error)
	ReadImage     func(path string) ([]byte, error)
	Classify      func(img []byte) (vision.Classification, int, error)
	Propose       func(img []byte, transcript, goal string) (vision.Action, int, error)
	Send          func(steps string) error
	Sleep         func(ms int)
	Budget        *vision.Budget
	DismissTokens []string
	MaxStalls     int
}

// summarize renders the last n turns as a compact text summary for the planner.
func summarize(tr *Transcript, n int) string {
	start := 0
	if len(tr.Turns) > n {
		start = len(tr.Turns) - n
	}
	var b strings.Builder
	for i := start; i < len(tr.Turns); i++ {
		t := tr.Turns[i]
		fmt.Fprintf(&b, "- saw %s; did %s; %s\n", t.Class, orNone(t.Action), changed(t.ScreenChanged))
	}
	if b.Len() == 0 {
		return "(nothing yet)"
	}
	return b.String()
}

func orNone(s string) string {
	if s == "" {
		return "(nothing)"
	}
	return s
}
func changed(c bool) string {
	if c {
		return "screen changed"
	}
	return "screen did NOT change"
}

// baseTurn constructs a base Turn with the common classification data;
// callers set Action, Reasoning, Prediction, Note as needed.
func baseTurn(goal SubGoal, shot string, cl vision.Classification, changedScreen bool, neurons int) Turn {
	return Turn{
		SubGoal:       goal.Name,
		Shot:          shot,
		Class:         string(cl.Class),
		Confidence:    cl.Confidence,
		ScreenChanged: changedScreen,
		Neurons:       neurons,
	}
}

// RunSubGoal drives one sub-goal to completion or abort, appending a Turn per
// iteration to tr. It never returns a Go error — every failure is an Outcome —
// so the session driver decides whether to continue.
func RunSubGoal(d Deps, goal SubGoal, tr *Transcript) Outcome {
	if d.MaxStalls <= 0 {
		d.MaxStalls = 3
	}
	steps := 0
	stalls := 0
	recovers := 0
	recoverCap := 2*len(d.DismissTokens) + 1
	prevClass := vision.ScreenClass("")

	for {
		shot, err := d.Capture(goal.Name)
		if err != nil {
			return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: fmt.Sprintf("capture: %v", err)}
		}
		img, err := d.ReadImage(shot)
		if err != nil {
			return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: fmt.Sprintf("read shot: %v", err)}
		}
		cl, neurons, err := d.Classify(img)
		if berr := d.Budget.Add(neurons); berr != nil {
			changedScreen := prevClass != "" && cl.Class != prevClass
			turn := baseTurn(goal, shot, cl, changedScreen, neurons)
			turn.Note = "neuron budget exceeded"
			tr.Turns = append(tr.Turns, turn)
			return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: "neuron budget exceeded"}
		}
		if err != nil {
			return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: fmt.Sprintf("classify: %v", err)}
		}
		changedScreen := prevClass != "" && cl.Class != prevClass

		// Reached?
		if cl.Class == goal.Target && cl.Confidence >= goal.ConfidenceFloor {
			turn := baseTurn(goal, shot, cl, changedScreen, neurons)
			turn.Note = "target reached"
			tr.Turns = append(tr.Turns, turn)
			return Outcome{Status: "reached", SubGoal: goal.Name}
		}

		// RECOVER on a modal or repeated stall.
		if cl.Class == vision.ClassModal || stalls > d.MaxStalls {
			if recovers >= recoverCap {
				turn := baseTurn(goal, shot, cl, changedScreen, neurons)
				turn.Note = "recover budget exhausted"
				tr.Turns = append(tr.Turns, turn)
				return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: "recover budget exhausted"}
			}
			token := ""
			if len(d.DismissTokens) > 0 {
				token = d.DismissTokens[recovers%len(d.DismissTokens)]
				if err := d.Send(token); err != nil {
					turn := baseTurn(goal, shot, cl, changedScreen, neurons)
					turn.Action = token
					turn.Note = fmt.Sprintf("recover send: %v", err)
					tr.Turns = append(tr.Turns, turn)
					return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: fmt.Sprintf("recover send: %v", err)}
				}
			}
			recovers++
			stalls = 0
			d.Sleep(500)
			turn := baseTurn(goal, shot, cl, changedScreen, neurons)
			turn.Action = token
			turn.Note = "recover"
			tr.Turns = append(tr.Turns, turn)
			prevClass = cl.Class
			continue
		}

		// Step budget guards the acted turns below.
		if steps >= goal.StepBudget {
			turn := baseTurn(goal, shot, cl, changedScreen, neurons)
			turn.Note = "step budget exhausted"
			tr.Turns = append(tr.Turns, turn)
			return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: "step budget exhausted"}
		}

		// Plan.
		act, pneurons, perr := d.Propose(img, summarize(tr, 6), fmt.Sprintf("reach %s", goal.Target))
		if berr := d.Budget.Add(pneurons); berr != nil {
			turn := baseTurn(goal, shot, cl, changedScreen, neurons+pneurons)
			turn.Note = "neuron budget exceeded"
			tr.Turns = append(tr.Turns, turn)
			return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: "neuron budget exceeded"}
		}
		turn := baseTurn(goal, shot, cl, changedScreen, neurons+pneurons)
		if perr != nil {
			// A bad/unparseable action is a stall, not a crash: re-observe.
			if errors.Is(perr, vision.ErrBadAction) {
				stalls++
				turn.Note = "planner returned a bad action; re-observing"
				tr.Turns = append(tr.Turns, turn)
				prevClass = cl.Class
				continue
			}
			// Propose error: record it and abort.
			turn.Note = fmt.Sprintf("propose error: %v", perr)
			tr.Turns = append(tr.Turns, turn)
			return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: fmt.Sprintf("propose: %v", perr)}
		}
		turn.Reasoning = act.Reasoning
		turn.Prediction = act.Prediction

		switch act.Kind {
		case vision.ActionGiveUp:
			turn.Action = "give_up"
			turn.Note = act.Reasoning
			tr.Turns = append(tr.Turns, turn)
			return Outcome{Status: "gave_up", SubGoal: goal.Name, Reason: act.Reasoning}
		case vision.ActionWait:
			turn.Action = fmt.Sprintf("wait:%d", act.WaitMs)
			d.Sleep(act.WaitMs)
		case vision.ActionPress:
			turn.Action = act.Token
			if err := d.Send(act.Token); err != nil {
				turn.Note = fmt.Sprintf("send error: %v", err)
				tr.Turns = append(tr.Turns, turn)
				return Outcome{Status: "aborted", SubGoal: goal.Name, Reason: fmt.Sprintf("send %q: %v", act.Token, err)}
			}
		}

		// A turn that did not change the screen from the previous acted turn is a stall.
		if !changedScreen && prevClass != "" {
			stalls++
		} else {
			stalls = 0
		}
		tr.Turns = append(tr.Turns, turn)
		prevClass = cl.Class
		steps++
	}
}
