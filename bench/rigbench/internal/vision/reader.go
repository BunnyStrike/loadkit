package vision

import (
	"encoding/json"
	"fmt"
)

// ScreenClass is the coarse category the reader assigns a screenshot.
type ScreenClass string

const (
	ClassMainMenu ScreenClass = "main_menu"
	ClassSettings ScreenClass = "settings"
	ClassLoading  ScreenClass = "loading"
	ClassGameplay ScreenClass = "gameplay"
	ClassModal    ScreenClass = "modal"
	ClassUnknown  ScreenClass = "unknown"
)

// Classification is one screen-classify turn's result.
type Classification struct {
	Class      ScreenClass
	Confidence float64
}

// SettingRead is one graphics option read off a settings screen. Region is
// fractional x0,y0,x1,y1 of the frame for the option's on-screen row (zero =
// whole page), used to crop the evidence shown at the inline-confirm gate.
type SettingRead struct {
	Name       string
	Value      string
	MenuPath   string
	Region     [4]float64
	Confidence float64
}

// Reader classifies screens and extracts settings via function-calling.
type Reader struct {
	R             Runner
	ClassifyModel string
	ReadModel     string
	PlanModel     string // planner model for Propose (nav loop); zero value fine when unused
}

const classifySchema = `{"type":"object","properties":{
"class":{"type":"string","enum":["main_menu","settings","loading","gameplay","modal","unknown"]},
"confidence":{"type":"number"}},"required":["class","confidence"]}`

func (r *Reader) Classify(imagePNG []byte) (Classification, int, error) {
	tools := []Tool{{
		Name:        "classify_screen",
		Description: "Report which kind of game screen this screenshot shows and your confidence 0..1.",
		Parameters:  json.RawMessage(classifySchema),
	}}
	res, err := r.R.Run(r.ClassifyModel, imagePNG,
		"You classify a video game screenshot. Call classify_screen exactly once.",
		"Classify this screen.", tools)
	if err != nil {
		return Classification{}, 0, err
	}
	var a struct {
		Class      string  `json:"class"`
		Confidence float64 `json:"confidence"`
	}
	if err := json.Unmarshal(res.Arguments, &a); err != nil {
		return Classification{}, res.Neurons, fmt.Errorf("vision: classify args: %w", err)
	}
	return Classification{Class: ScreenClass(a.Class), Confidence: a.Confidence}, res.Neurons, nil
}

const readSchema = `{"type":"object","properties":{"settings":{"type":"array","items":{
"type":"object","properties":{
"name":{"type":"string"},"value":{"type":"string"},"menu_path":{"type":"string"},
"region":{"type":"array","items":{"type":"number"}},"confidence":{"type":"number"}},
"required":["name","value","confidence"]}}},"required":["settings"]}`

func (r *Reader) ReadSettings(imagePNG []byte) ([]SettingRead, int, error) {
	tools := []Tool{{
		Name:        "report_settings",
		Description: "Report every graphics/display option visible on this settings screen, its current value, its menu path, and your confidence 0..1. Include an optional region [x0,y0,x1,y1] as fractions of the frame for the option's row.",
		Parameters:  json.RawMessage(readSchema),
	}}
	res, err := r.R.Run(r.ReadModel, imagePNG,
		"You read a video game settings screen. Call report_settings exactly once with every visible option.",
		"Read every graphics/display option and its current value.", tools)
	if err != nil {
		return nil, 0, err
	}
	var a struct {
		Settings []struct {
			Name       string     `json:"name"`
			Value      string     `json:"value"`
			MenuPath   string     `json:"menu_path"`
			Region     [4]float64 `json:"region"`
			Confidence float64    `json:"confidence"`
		} `json:"settings"`
	}
	if err := json.Unmarshal(res.Arguments, &a); err != nil {
		return nil, res.Neurons, fmt.Errorf("vision: read args: %w", err)
	}
	out := make([]SettingRead, 0, len(a.Settings))
	for _, s := range a.Settings {
		out = append(out, SettingRead{Name: s.Name, Value: s.Value, MenuPath: s.MenuPath, Region: s.Region, Confidence: s.Confidence})
	}
	return out, res.Neurons, nil
}
