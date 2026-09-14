package input

import (
	"bytes"
	"fmt"
	"strings"
	"testing"
	"time"
)

func newTestManual() (*Manual, *bytes.Buffer) {
	var out bytes.Buffer
	m := NewManual(&out)
	m.sleep = func(time.Duration) {} // don't actually block the test suite
	return m, &out
}

func TestManualRecordsExactSequence(t *testing.T) {
	m, _ := newTestManual()

	if err := m.Key(KeyEnter, 50); err != nil {
		t.Fatalf("Key: %v", err)
	}
	if err := m.Button(ButtonA, 80); err != nil {
		t.Fatalf("Button: %v", err)
	}
	if err := m.Axis(AxisLeftX, 0.5, 100); err != nil {
		t.Fatalf("Axis: %v", err)
	}
	if err := m.Wait(200); err != nil {
		t.Fatalf("Wait: %v", err)
	}
	if err := m.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	want := []string{
		"press KEY Enter (hold 50ms)",
		"press BUTTON A (hold 80ms)",
		"move AXIS LeftX to 0.50 (hold 100ms, then release to neutral)",
		"wait 200ms",
		"done - route complete",
	}
	if len(m.Actions) != len(want) {
		t.Fatalf("Actions = %v, want %d entries", m.Actions, len(want))
	}
	for i, w := range want {
		if m.Actions[i] != w {
			t.Errorf("Actions[%d] = %q, want %q", i, m.Actions[i], w)
		}
	}
}

func TestManualPrintsToWriter(t *testing.T) {
	m, out := newTestManual()

	if err := m.Key(KeyW, 30); err != nil {
		t.Fatalf("Key: %v", err)
	}

	if !strings.Contains(out.String(), "press KEY W") {
		t.Errorf("out = %q, want it to contain the printed instruction", out.String())
	}
}

func TestManualNilWriterDoesNotPanic(t *testing.T) {
	m := NewManual(nil)
	m.sleep = func(time.Duration) {}
	if err := m.Key(KeyEscape, 10); err != nil {
		t.Fatalf("Key: %v", err)
	}
	if len(m.Actions) != 1 {
		t.Fatalf("Actions = %v, want 1 entry even with a nil writer", m.Actions)
	}
}

func TestManualAxisClampsOutOfRangeValue(t *testing.T) {
	m, _ := newTestManual()

	if err := m.Axis(AxisRightY, 5.0, 10); err != nil {
		t.Fatalf("Axis: %v", err)
	}
	if !strings.Contains(m.Actions[0], "to 1.00") {
		t.Errorf("Actions[0] = %q, want the clamped value 1.00, not the raw 5.00", m.Actions[0])
	}

	if err := m.Axis(AxisRightY, -5.0, 10); err != nil {
		t.Fatalf("Axis: %v", err)
	}
	if !strings.Contains(m.Actions[1], "to -1.00") {
		t.Errorf("Actions[1] = %q, want the clamped value -1.00, not the raw -5.00", m.Actions[1])
	}
}

// TestManualButtonTriggerRecordsPullWording checks the two triggers get
// their own "pull the LEFT/RIGHT trigger (LT/RT)" wording rather than the
// generic "press BUTTON <name>" every other Button gets - see Button's doc
// comment in backend_manual.go for why a human replaying this by hand needs
// the distinction.
func TestManualButtonTriggerRecordsPullWording(t *testing.T) {
	m, _ := newTestManual()

	if err := m.Button(ButtonTriggerLeft, 80); err != nil {
		t.Fatalf("Button: %v", err)
	}
	if err := m.Button(ButtonTriggerRight, 120); err != nil {
		t.Fatalf("Button: %v", err)
	}

	want := []string{
		"pull the LEFT trigger (LT) (hold 80ms)",
		"pull the RIGHT trigger (RT) (hold 120ms)",
	}
	if len(m.Actions) != len(want) {
		t.Fatalf("Actions = %v, want %v", m.Actions, want)
	}
	for i, w := range want {
		if m.Actions[i] != w {
			t.Errorf("Actions[%d] = %q, want %q", i, m.Actions[i], w)
		}
	}
}

func TestManualKeyDownKeyUp(t *testing.T) {
	m, out := newTestManual()

	if err := m.KeyDown(KeyShiftR); err != nil {
		t.Fatalf("KeyDown: %v", err)
	}
	if err := m.KeyUp(KeyShiftR); err != nil {
		t.Fatalf("KeyUp: %v", err)
	}

	want := []string{"HOLD KEY ShiftR", "RELEASE KEY ShiftR"}
	if len(m.Actions) != len(want) {
		t.Fatalf("Actions = %v, want %v", m.Actions, want)
	}
	for i, w := range want {
		if m.Actions[i] != w {
			t.Errorf("Actions[%d] = %q, want %q", i, m.Actions[i], w)
		}
	}
	if !strings.Contains(out.String(), "HOLD KEY ShiftR") {
		t.Errorf("out = %q, want it to contain the printed HOLD instruction", out.String())
	}
}

// TestManualChordRecordsDownDownUpUpInCorrectOrder drives a parsed chord
// step (executeChord in step.go) against Manual end to end - the same path
// `rigbench input send --backend manual chord:shift_r+f12` takes - and
// checks the printed instructions read as "hold Shift_R, tap F12, release
// Shift_R": down, down, [[wait]], up (reverse order), up (reverse order).
// This is the requirement that a human can replay a chord route by hand
// from Manual's output alone.
func TestManualChordRecordsDownDownUpUpInCorrectOrder(t *testing.T) {
	m, _ := newTestManual()

	s, err := ParseStep("chord:shift_r+f12")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if err := s.Execute(m); err != nil {
		t.Fatalf("Execute: %v", err)
	}

	want := []string{
		"HOLD KEY ShiftR",
		"HOLD KEY F12",
		fmt.Sprintf("wait %dms", DefaultHoldMs),
		"RELEASE KEY F12",
		"RELEASE KEY ShiftR",
	}
	if len(m.Actions) != len(want) {
		t.Fatalf("Actions = %v, want %v", m.Actions, want)
	}
	for i, w := range want {
		if m.Actions[i] != w {
			t.Errorf("Actions[%d] = %q, want %q", i, m.Actions[i], w)
		}
	}
}

func TestManualMouseMoveAbsRecordsCoordinates(t *testing.T) {
	m, out := newTestManual()

	if err := m.MouseMoveAbs(16000, 8000); err != nil {
		t.Fatalf("MouseMoveAbs: %v", err)
	}
	want := "move MOUSE to abs (16000,8000)"
	if len(m.Actions) != 1 || m.Actions[0] != want {
		t.Errorf("Actions = %v, want [%q]", m.Actions, want)
	}
	if !strings.Contains(out.String(), want) {
		t.Errorf("out = %q, want it to contain %q", out.String(), want)
	}
}

func TestManualMouseMoveAbsClampsOutOfRangeCoordinates(t *testing.T) {
	m, _ := newTestManual()

	if err := m.MouseMoveAbs(-100, PointerAbsRange+5000); err != nil {
		t.Fatalf("MouseMoveAbs: %v", err)
	}
	want := fmt.Sprintf("move MOUSE to abs (0,%d)", PointerAbsRange)
	if len(m.Actions) != 1 || m.Actions[0] != want {
		t.Errorf("Actions = %v, want [%q]", m.Actions, want)
	}
}

func TestManualMouseClickRecords(t *testing.T) {
	m, out := newTestManual()

	if err := m.MouseClick(MouseLeft, 120); err != nil {
		t.Fatalf("MouseClick: %v", err)
	}
	want := "click MOUSE Left (hold 120ms)"
	if len(m.Actions) != 1 || m.Actions[0] != want {
		t.Errorf("Actions = %v, want [%q]", m.Actions, want)
	}
	if !strings.Contains(out.String(), want) {
		t.Errorf("out = %q, want it to contain %q", out.String(), want)
	}
}

func TestManualMouseMoveRelRecordsDelta(t *testing.T) {
	m, out := newTestManual()

	if err := m.MouseMoveRel(100, -50); err != nil {
		t.Fatalf("MouseMoveRel: %v", err)
	}
	want := "move MOUSE rel (100,-50)"
	if len(m.Actions) != 1 || m.Actions[0] != want {
		t.Errorf("Actions = %v, want [%q]", m.Actions, want)
	}
	if !strings.Contains(out.String(), want) {
		t.Errorf("out = %q, want it to contain %q", out.String(), want)
	}
}

func TestManualMouseClickRelRecords(t *testing.T) {
	m, out := newTestManual()

	if err := m.MouseClickRel(MouseRight, 150); err != nil {
		t.Fatalf("MouseClickRel: %v", err)
	}
	want := "click RELATIVE MOUSE Right (hold 150ms)"
	if len(m.Actions) != 1 || m.Actions[0] != want {
		t.Errorf("Actions = %v, want [%q]", m.Actions, want)
	}
	if !strings.Contains(out.String(), want) {
		t.Errorf("out = %q, want it to contain %q", out.String(), want)
	}
}

// TestManualMouseRelStepsExecuteEndToEnd drives parsed mouserel:/clickrel:
// steps (step.go's Execute) against Manual end to end - the same path
// `rigbench input send --backend manual mouserel:... clickrel` takes.
func TestManualMouseRelStepsExecuteEndToEnd(t *testing.T) {
	m, _ := newTestManual()

	moveStep, err := ParseStep("mouserel:20,30")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if err := moveStep.Execute(m); err != nil {
		t.Fatalf("Execute: %v", err)
	}
	clickStep, err := ParseStep("clickrel:right:100")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if err := clickStep.Execute(m); err != nil {
		t.Fatalf("Execute: %v", err)
	}

	want := []string{
		"move MOUSE rel (20,30)",
		"click RELATIVE MOUSE Right (hold 100ms)",
	}
	if len(m.Actions) != len(want) {
		t.Fatalf("Actions = %v, want %v", m.Actions, want)
	}
	for i, w := range want {
		if m.Actions[i] != w {
			t.Errorf("Actions[%d] = %q, want %q", i, m.Actions[i], w)
		}
	}
}

func TestManualName(t *testing.T) {
	m, _ := newTestManual()
	if m.Name() != "manual" {
		t.Errorf("Name() = %q, want %q", m.Name(), "manual")
	}
}
