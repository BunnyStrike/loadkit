package main

import (
	"testing"

	"github.com/bunnystrike/rigbench/internal/capmap"
	"github.com/bunnystrike/rigbench/internal/vision"
)

// fakeReaderRunner returns a canned settings read once, then an empty read
// (to end the walk).
type scriptRunner struct {
	calls int
}

func (s *scriptRunner) Run(model string, img []byte, sys, user string, tools []vision.Tool) (*vision.RunResult, error) {
	s.calls++
	if s.calls == 1 {
		return &vision.RunResult{ToolName: "report_settings", Neurons: 1000,
			Arguments: []byte(`{"settings":[{"name":"Frame Generation","value":"On","confidence":0.8},{"name":"Texture Quality","value":"High","confidence":0.9}]}`)}, nil
	}
	return &vision.RunResult{ToolName: "report_settings", Neurons: 500, Arguments: []byte(`{"settings":[]}`)}, nil
}

func TestRunMapSessionUnattendedFlagsCriticalNeedsConfirm(t *testing.T) {
	r := &vision.Reader{R: &scriptRunner{}, ReadModel: "gemma", ClassifyModel: "gemma"}
	var sent []string
	d := mapDeps{
		Capture:   func(label string) (string, error) { return "shot-" + label + ".png", nil },
		Send:      func(steps string) error { sent = append(sent, steps); return nil },
		Reader:    r,
		Budget:    vision.NewBudget(5000),
		Config:    map[string]string{}, // no config → frame-gen unverifiable
		Confirm:   nil,                 // unattended
		Now:       func() string { return "2026-09-15T00:00:00Z" },
		ReadImage: func(p string) ([]byte, error) { return []byte(p), nil },
	}
	g, err := runMapSession("123", "b1", "gemma", 8, d)
	if err != nil {
		t.Fatalf("runMapSession: %v", err)
	}
	// Frame Generation is critical + unverifiable + unattended → needs_confirm.
	var fg *capmap.Setting
	for i := range g.Settings {
		if g.Settings[i].Name == "Frame Generation" {
			fg = &g.Settings[i]
		}
	}
	if fg == nil {
		t.Fatal("frame generation missing from map")
	}
	if fg.Status != capmap.StatusNeedsConfirm {
		t.Errorf("frame-gen status = %v, want needs_confirm (critical, unattended)", fg.Status)
	}
	if g.Trusted() {
		t.Error("map with a needs_confirm critical must not be Trusted()")
	}
	if len(sent) == 0 {
		t.Error("expected tab-advance input between page reads")
	}
}

func TestRunMapSessionAttendedConfirmPromotes(t *testing.T) {
	r := &vision.Reader{R: &scriptRunner{}, ReadModel: "gemma", ClassifyModel: "gemma"}
	confirm := func(page int, crops []string, critical []capmap.Setting) (map[int]string, error) {
		out := map[int]string{}
		for i := range critical {
			out[i] = "Off" // operator confirms/corrects to Off
		}
		return out, nil
	}
	d := mapDeps{
		Capture:   func(label string) (string, error) { return "s.png", nil },
		Send:      func(steps string) error { return nil },
		Reader:    r,
		Budget:    vision.NewBudget(5000),
		Config:    map[string]string{},
		Confirm:   confirm,
		Now:       func() string { return "T" },
		ReadImage: func(p string) ([]byte, error) { return []byte(p), nil },
	}
	g, err := runMapSession("123", "b1", "gemma", 8, d)
	if err != nil {
		t.Fatalf("runMapSession: %v", err)
	}
	for _, s := range g.Settings {
		if s.Name == "Frame Generation" {
			if s.Status != capmap.StatusHumanConfirmed || s.Current != "Off" || s.ConfirmedBy == "" {
				t.Errorf("frame-gen after confirm = %+v, want human_confirmed/Off/confirmedBy set", s)
			}
		}
	}
	if !g.Trusted() {
		t.Error("all critical human_confirmed → Trusted() must be true")
	}
}
