package vision

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestProposeParsesPressAction(t *testing.T) {
	f := &fakeRunner{res: &RunResult{ToolName: "propose_action", Neurons: 1200,
		Arguments: json.RawMessage(`{"kind":"press","token":"btn:a","reasoning":"dismiss popup","prediction":"main_menu","confidence":0.9}`)}}
	r := &Reader{R: f, PlanModel: "gemma"}
	a, neurons, err := r.Propose([]byte("png"), "turn1: pressed start", "reach main_menu")
	if err != nil {
		t.Fatalf("Propose: %v", err)
	}
	if a.Kind != ActionPress || a.Token != "btn:a" || a.Prediction != "main_menu" {
		t.Errorf("action = %+v", a)
	}
	if neurons != 1200 {
		t.Errorf("neurons = %d, want 1200", neurons)
	}
	if f.last.model != "gemma" {
		t.Errorf("used model %q, want gemma (PlanModel)", f.last.model)
	}
	if len(f.last.tools) != 1 || f.last.tools[0].Name != "propose_action" {
		t.Errorf("must offer exactly the propose_action tool, got %+v", f.last.tools)
	}
}

func TestProposeWaitAndGiveUp(t *testing.T) {
	fw := &fakeRunner{res: &RunResult{ToolName: "propose_action", Neurons: 100,
		Arguments: json.RawMessage(`{"kind":"wait","wait_ms":3000,"reasoning":"loading","prediction":"gameplay","confidence":0.6}`)}}
	a, _, err := (&Reader{R: fw, PlanModel: "m"}).Propose([]byte("x"), "", "g")
	if err != nil || a.Kind != ActionWait || a.WaitMs != 3000 {
		t.Fatalf("wait action = %+v err=%v", a, err)
	}
	fg := &fakeRunner{res: &RunResult{ToolName: "propose_action", Neurons: 100,
		Arguments: json.RawMessage(`{"kind":"give_up","reasoning":"stuck","confidence":0.2}`)}}
	a, _, err = (&Reader{R: fg, PlanModel: "m"}).Propose([]byte("x"), "", "g")
	if err != nil || a.Kind != ActionGiveUp {
		t.Fatalf("give_up action = %+v err=%v", a, err)
	}
}

func TestProposeClampsWaitMs(t *testing.T) {
	fHuge := &fakeRunner{res: &RunResult{ToolName: "propose_action", Neurons: 100,
		Arguments: json.RawMessage(`{"kind":"wait","wait_ms":999999999,"reasoning":"loading","prediction":"gameplay","confidence":0.6}`)}}
	a, _, err := (&Reader{R: fHuge, PlanModel: "m"}).Propose([]byte("x"), "", "g")
	if err != nil {
		t.Fatalf("Propose: %v", err)
	}
	if a.WaitMs != maxProposeWaitMs {
		t.Errorf("WaitMs = %d, want clamped to %d", a.WaitMs, maxProposeWaitMs)
	}

	fNeg := &fakeRunner{res: &RunResult{ToolName: "propose_action", Neurons: 100,
		Arguments: json.RawMessage(`{"kind":"wait","wait_ms":-5000,"reasoning":"loading","prediction":"gameplay","confidence":0.6}`)}}
	a, _, err = (&Reader{R: fNeg, PlanModel: "m"}).Propose([]byte("x"), "", "g")
	if err != nil {
		t.Fatalf("Propose: %v", err)
	}
	if a.WaitMs != 0 {
		t.Errorf("WaitMs = %d, want clamped to 0", a.WaitMs)
	}
}

func TestProposeUnknownKindIsError(t *testing.T) {
	f := &fakeRunner{res: &RunResult{ToolName: "propose_action", Neurons: 50,
		Arguments: json.RawMessage(`{"kind":"teleport","confidence":0.9}`)}}
	_, neurons, err := (&Reader{R: f, PlanModel: "m"}).Propose([]byte("x"), "", "g")
	if !errors.Is(err, ErrBadAction) {
		t.Fatalf("want ErrBadAction, got %v", err)
	}
	if neurons != 50 {
		t.Errorf("neurons must be reported even on bad action, got %d", neurons)
	}
}
