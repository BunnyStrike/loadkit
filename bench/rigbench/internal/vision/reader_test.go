package vision

import (
	"encoding/json"
	"testing"
)

type fakeRunner struct {
	res  *RunResult
	err  error
	last struct {
		model string
		tools []Tool
	}
}

func (f *fakeRunner) Run(model string, img []byte, sys, user string, tools []Tool) (*RunResult, error) {
	f.last.model = model
	f.last.tools = tools
	return f.res, f.err
}

func TestClassifyParsesToolCall(t *testing.T) {
	f := &fakeRunner{res: &RunResult{ToolName: "classify_screen", Neurons: 900,
		Arguments: json.RawMessage(`{"class":"settings","confidence":0.88}`)}}
	r := &Reader{R: f, ClassifyModel: "gemma", ReadModel: "gemma"}
	got, neurons, err := r.Classify([]byte("png"))
	if err != nil {
		t.Fatalf("Classify: %v", err)
	}
	if got.Class != ClassSettings || got.Confidence != 0.88 {
		t.Errorf("got %+v, want settings/0.88", got)
	}
	if neurons != 900 {
		t.Errorf("neurons = %d, want 900", neurons)
	}
	if f.last.model != "gemma" {
		t.Errorf("used model %q, want gemma", f.last.model)
	}
	if len(f.last.tools) != 1 || f.last.tools[0].Name != "classify_screen" {
		t.Errorf("classify must offer exactly the classify_screen tool, got %+v", f.last.tools)
	}
}

func TestReadSettingsParsesList(t *testing.T) {
	f := &fakeRunner{res: &RunResult{ToolName: "report_settings", Neurons: 1500,
		Arguments: json.RawMessage(`{"settings":[
			{"name":"Frame Generation","value":"On","menu_path":"Graphics > Advanced","confidence":0.8},
			{"name":"Upscaling","value":"FSR 3 Quality","menu_path":"Graphics","confidence":0.7}
		]}`)}}
	r := &Reader{R: f, ClassifyModel: "gemma", ReadModel: "gemma"}
	got, neurons, err := r.ReadSettings([]byte("png"))
	if err != nil {
		t.Fatalf("ReadSettings: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d settings, want 2", len(got))
	}
	if got[0].Name != "Frame Generation" || got[0].Value != "On" || got[0].MenuPath != "Graphics > Advanced" {
		t.Errorf("setting[0] = %+v", got[0])
	}
	if neurons != 1500 {
		t.Errorf("neurons = %d, want 1500", neurons)
	}
}
