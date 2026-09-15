package main

import (
	"fmt"
	"io"
	"testing"
	"time"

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

// TestParseConfirmLineNeverAutoPromotesOnBlankOrFumble reproduces the final
// review's finding on the attended inline-confirm path: a bare Enter used to
// return an entry for EVERY critical setting on the page (defaulted to its
// current read), silently promoting all of them to human_confirmed. It must
// now leave every unanswered/blank/unrecognized setting out of the map
// entirely, and only promote a setting the operator explicitly answered.
func TestParseConfirmLineNeverAutoPromotesOnBlankOrFumble(t *testing.T) {
	critical := []capmap.Setting{
		{Name: "Frame Generation", Current: "On"},
		{Name: "Upscaling", Current: "FSR3"},
		{Name: "VSync", Current: "Off"},
	}

	t.Run("blank line promotes nothing", func(t *testing.T) {
		out := parseConfirmLine("", critical)
		if len(out) != 0 {
			t.Errorf("blank line: got %v, want empty map (no auto-accept)", out)
		}
	})

	t.Run("fewer fields than criticals leaves the rest unresolved", func(t *testing.T) {
		out := parseConfirmLine("y", critical) // only answers setting 0
		if len(out) != 1 || out[0] != "On" {
			t.Errorf("got %v, want only index 0 = %q", out, "On")
		}
	})

	t.Run("mixed y/reject/correction/fumble per field", func(t *testing.T) {
		// y=accept, R=reject (case-insensitive, NOT a corrected value),
		// FSR2=a real typed correction.
		out := parseConfirmLine("y|R|FSR2", []capmap.Setting{
			{Name: "Frame Generation", Current: "On"},
			{Name: "VSync", Current: "Off"},
			{Name: "Upscaling", Current: "FSR3"},
		})
		want := map[int]string{0: "On", 2: "FSR2"}
		if len(out) != len(want) || out[0] != want[0] || out[2] != want[2] {
			t.Errorf("got %v, want %v (index 1 rejected, left out)", out, want)
		}
		if _, ok := out[1]; ok {
			t.Errorf("index 1 (R = reject) must not appear in the map, got %q", out[1])
		}
	})
}

// TestReadLineSharedChannelSurvivesATimedOutPrior reproduces the review
// finding directly: a first prompt times out waiting for input, then a
// second prompt reads from the SAME channel (as buildConfirmFunc's single
// startLineReader wires it) and must receive the operator's next line —
// proving the timed-out read left no stray reader competing for that line.
// Under the old per-call-goroutine design this scenario had two goroutines
// racing pr's data; here readLine never starts a reader itself, so there is
// only ever the one goroutine startLineReader started.
func TestReadLineSharedChannelSurvivesATimedOutPrior(t *testing.T) {
	pr, pw := io.Pipe()
	defer pw.Close()
	lines := startLineReader(pr)

	// Page 1: nothing typed before its short deadline -> times out, and must
	// NOT consume the line written afterward for page 2.
	if _, err := readLine(lines, 20*time.Millisecond); err == nil {
		t.Fatal("page 1: expected a timeout error, got nil")
	}

	// Operator now types a line, meant for page 2.
	go func() { fmt.Fprintln(pw, "answer-for-page-2") }()

	// Page 2 reads from the same shared channel and must get that line, not
	// time out and not receive anything left over from page 1 (there was
	// nothing to leave over: one reader, one line, one recipient).
	line, err := readLine(lines, time.Second)
	if err != nil {
		t.Fatalf("page 2: unexpected error: %v", err)
	}
	if line != "answer-for-page-2" {
		t.Fatalf("page 2: got %q, want %q", line, "answer-for-page-2")
	}
}

// TestReadLineSharedChannelPreservesOrder feeds two answers in sequence
// through one startLineReader and asserts each readLine call gets the
// answer meant for it, in order — the shared channel is what guarantees a
// later page's confirm reads the line typed for IT rather than one a
// still-running earlier reader grabbed first.
func TestReadLineSharedChannelPreservesOrder(t *testing.T) {
	pr, pw := io.Pipe()
	defer pw.Close()
	lines := startLineReader(pr)

	go func() {
		fmt.Fprintln(pw, "first")
		fmt.Fprintln(pw, "second")
	}()

	first, err := readLine(lines, time.Second)
	if err != nil {
		t.Fatalf("first read: %v", err)
	}
	if first != "first" {
		t.Fatalf("first read = %q, want %q", first, "first")
	}

	second, err := readLine(lines, time.Second)
	if err != nil {
		t.Fatalf("second read: %v", err)
	}
	if second != "second" {
		t.Fatalf("second read = %q, want %q", second, "second")
	}
}
