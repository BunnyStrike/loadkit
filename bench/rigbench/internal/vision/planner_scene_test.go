package vision

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestProposeSceneMoveCameraClampsAndValidates(t *testing.T) {
	f := &fakeRunner{res: &RunResult{ToolName: "propose_scene_action", Neurons: 300,
		Arguments: json.RawMessage(`{"kind":"move_camera","stick":"rx","deflection":1.9,"duration_ms":999999,"reasoning":"pan right to the city","prediction":"busier skyline","confidence":0.8}`)}}
	r := &Reader{R: f, PlanModel: "gemma"}
	a, neurons, err := r.ProposeScene([]byte("png"), "at gameplay", "find a demanding vantage")
	if err != nil {
		t.Fatalf("ProposeScene: %v", err)
	}
	if a.Kind != ActionMoveCamera || a.Stick != "rx" {
		t.Errorf("action = %+v", a)
	}
	if a.Deflection != 1.0 {
		t.Errorf("deflection %.2f, want clamped to 1.0", a.Deflection)
	}
	if a.DurationMs != maxProposeWaitMs {
		t.Errorf("duration %d, want clamped to %d", a.DurationMs, maxProposeWaitMs)
	}
	if neurons != 300 {
		t.Errorf("neurons = %d, want 300", neurons)
	}
	if len(f.last.tools) != 1 || f.last.tools[0].Name != "propose_scene_action" {
		t.Errorf("must offer exactly propose_scene_action, got %+v", f.last.tools)
	}
}

func TestProposeSceneMarkAndGiveUp(t *testing.T) {
	fm := &fakeRunner{res: &RunResult{ToolName: "propose_scene_action", Neurons: 50,
		Arguments: json.RawMessage(`{"kind":"mark_scene_candidate","reasoning":"dense geometry + effects","confidence":0.75}`)}}
	a, _, err := (&Reader{R: fm, PlanModel: "m"}).ProposeScene([]byte("x"), "", "g")
	if err != nil || a.Kind != ActionMarkScene {
		t.Fatalf("mark action = %+v err=%v", a, err)
	}
}

func TestProposeSceneRejectsBadStick(t *testing.T) {
	f := &fakeRunner{res: &RunResult{ToolName: "propose_scene_action", Neurons: 20,
		Arguments: json.RawMessage(`{"kind":"move_camera","stick":"triangle","deflection":0.5,"duration_ms":300,"confidence":0.9}`)}}
	_, neurons, err := (&Reader{R: f, PlanModel: "m"}).ProposeScene([]byte("x"), "", "g")
	if !errors.Is(err, ErrBadAction) {
		t.Fatalf("want ErrBadAction for bad stick, got %v", err)
	}
	if neurons != 20 {
		t.Errorf("neurons must be reported even on bad action, got %d", neurons)
	}
}
