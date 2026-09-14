package input

import (
	"fmt"
	"strings"
	"testing"
)

// fakeBackend records every call it receives, so Step.Execute can be
// checked without a real (or manual/printing) Backend.
type fakeBackend struct {
	calls []string
	err   error // if set, every method returns this
}

func (f *fakeBackend) Name() string { return "fake" }

func (f *fakeBackend) Key(code KeyCode, holdMs int) error {
	f.calls = append(f.calls, "key "+code.String())
	return f.err
}

func (f *fakeBackend) KeyDown(code KeyCode) error {
	f.calls = append(f.calls, "down "+code.String())
	return f.err
}

func (f *fakeBackend) KeyUp(code KeyCode) error {
	f.calls = append(f.calls, "up "+code.String())
	return f.err
}

func (f *fakeBackend) Button(b Button, holdMs int) error {
	f.calls = append(f.calls, "btn "+b.String())
	return f.err
}

func (f *fakeBackend) Axis(a Axis, value float64, holdMs int) error {
	f.calls = append(f.calls, "axis "+a.String())
	return f.err
}

func (f *fakeBackend) MouseMoveAbs(x, y int) error {
	f.calls = append(f.calls, fmt.Sprintf("mouse %d,%d", x, y))
	return f.err
}

func (f *fakeBackend) MouseClick(b MouseButton, holdMs int) error {
	f.calls = append(f.calls, "click "+b.String())
	return f.err
}

func (f *fakeBackend) MouseMoveRel(dx, dy int) error {
	f.calls = append(f.calls, fmt.Sprintf("mouserel %d,%d", dx, dy))
	return f.err
}

func (f *fakeBackend) MouseClickRel(b MouseButton, holdMs int) error {
	f.calls = append(f.calls, "clickrel "+b.String())
	return f.err
}

func (f *fakeBackend) Wait(ms int) error {
	f.calls = append(f.calls, "wait")
	return f.err
}

func (f *fakeBackend) Close() error { return nil }

func TestParseStepKeyDefaultHold(t *testing.T) {
	s, err := ParseStep("key:enter")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepKey || s.Key != KeyEnter || s.HoldMs != DefaultHoldMs {
		t.Errorf("got %+v, want Kind=StepKey Key=KeyEnter HoldMs=%d", s, DefaultHoldMs)
	}
	if s.Raw() != "key:enter" {
		t.Errorf("Raw() = %q, want %q", s.Raw(), "key:enter")
	}
}

func TestParseStepKeyExplicitHold(t *testing.T) {
	s, err := ParseStep("key:down:200")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepKey || s.Key != KeyDown || s.HoldMs != 200 {
		t.Errorf("got %+v, want Kind=StepKey Key=KeyDown HoldMs=200", s)
	}
}

func TestParseStepButtonDefaultHold(t *testing.T) {
	s, err := ParseStep("btn:a")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepButton || s.Button != ButtonA || s.HoldMs != DefaultHoldMs {
		t.Errorf("got %+v, want Kind=StepButton Button=ButtonA HoldMs=%d", s, DefaultHoldMs)
	}
}

func TestParseStepButtonExplicitHold(t *testing.T) {
	s, err := ParseStep("btn:start:150")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepButton || s.Button != ButtonStart || s.HoldMs != 150 {
		t.Errorf("got %+v, want Kind=StepButton Button=ButtonStart HoldMs=150", s)
	}
}

// TestParseStepButtonTrigger checks btn:lt/btn:rt parse to the trigger
// Buttons - the ergonomics the brief for LT/RT support asked for are
// press+release with an optional holdMs, exactly like btn:lb/btn:rb above,
// even though the backend does more work under the hood (see
// backend_uinput_linux.go's triggerPressRelease).
func TestParseStepButtonTrigger(t *testing.T) {
	s, err := ParseStep("btn:lt")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepButton || s.Button != ButtonTriggerLeft || s.HoldMs != DefaultHoldMs {
		t.Errorf("got %+v, want Kind=StepButton Button=ButtonTriggerLeft HoldMs=%d", s, DefaultHoldMs)
	}

	s, err = ParseStep("btn:rt:150")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepButton || s.Button != ButtonTriggerRight || s.HoldMs != 150 {
		t.Errorf("got %+v, want Kind=StepButton Button=ButtonTriggerRight HoldMs=150", s)
	}
}

func TestParseStepAxis(t *testing.T) {
	s, err := ParseStep("axis:lx:0.5:300")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepAxis || s.Axis != AxisLeftX || s.Value != 0.5 || s.HoldMs != 300 {
		t.Errorf("got %+v, want Kind=StepAxis Axis=AxisLeftX Value=0.5 HoldMs=300", s)
	}
}

func TestParseStepAxisNegativeValue(t *testing.T) {
	s, err := ParseStep("axis:ry:-1:50")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Axis != AxisRightY || s.Value != -1 {
		t.Errorf("got %+v, want Axis=AxisRightY Value=-1", s)
	}
}

func TestParseStepChordTwoKeys(t *testing.T) {
	s, err := ParseStep("chord:shift_r+f12")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepChord || s.HoldMs != DefaultHoldMs {
		t.Fatalf("got %+v, want Kind=StepChord HoldMs=%d", s, DefaultHoldMs)
	}
	want := []KeyCode{KeyShiftR, KeyF12}
	if len(s.Chord) != len(want) {
		t.Fatalf("Chord = %v, want %v", s.Chord, want)
	}
	for i, k := range want {
		if s.Chord[i] != k {
			t.Errorf("Chord[%d] = %v, want %v", i, s.Chord[i], k)
		}
	}
}

func TestParseStepChordThreeKeys(t *testing.T) {
	s, err := ParseStep("chord:ctrl_l+shift_l+f1")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	want := []KeyCode{KeyCtrlL, KeyShiftL, KeyF1}
	if len(s.Chord) != len(want) {
		t.Fatalf("Chord = %v, want %v", s.Chord, want)
	}
	for i, k := range want {
		if s.Chord[i] != k {
			t.Errorf("Chord[%d] = %v, want %v", i, s.Chord[i], k)
		}
	}
}

func TestParseStepChordUnknownKeyRejectedEntirely(t *testing.T) {
	s, err := ParseStep("chord:shift_r+bogus")
	if err == nil {
		t.Fatal("ParseStep: want error for unknown key in chord, got nil")
	}
	if !strings.Contains(err.Error(), "unknown key name") {
		t.Errorf("err = %q, want it to say 'unknown key name'", err)
	}
	if !strings.Contains(err.Error(), "shift_r") {
		t.Errorf("err = %q, want it to list valid names (e.g. 'shift_r')", err)
	}
	// The whole step must come back zeroed - no partial Chord slice a
	// caller might mistakenly iterate and execute.
	if s.Kind != StepKey || len(s.Chord) != 0 {
		t.Errorf("ParseStep returned non-zero Step %+v alongside an error", s)
	}
}

func TestParseStepChordEmptyRejected(t *testing.T) {
	_, err := ParseStep("chord:")
	if err == nil {
		t.Fatal("ParseStep(\"chord:\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "missing keys") {
		t.Errorf("err = %q, want it to say 'missing keys'", err)
	}
}

func TestParseStepChordSingleKeyRejected(t *testing.T) {
	_, err := ParseStep("chord:f12")
	if err == nil {
		t.Fatal("ParseStep(\"chord:f12\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "at least 2 keys") {
		t.Errorf("err = %q, want it to say 'at least 2 keys'", err)
	}
}

func TestParseStepChordTrailingSeparatorRejected(t *testing.T) {
	_, err := ParseStep("chord:shift_r+")
	if err == nil {
		t.Fatal("ParseStep(\"chord:shift_r+\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "empty key name") {
		t.Errorf("err = %q, want it to say 'empty key name'", err)
	}
}

func TestParseStepMouse(t *testing.T) {
	s, err := ParseStep("mouse:16000,8000")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepMouse || s.MouseX != 16000 || s.MouseY != 8000 {
		t.Errorf("got %+v, want Kind=StepMouse MouseX=16000 MouseY=8000", s)
	}
}

func TestParseStepMouseBounds(t *testing.T) {
	s, err := ParseStep("mouse:0,32767")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.MouseX != 0 || s.MouseY != PointerAbsRange {
		t.Errorf("got %+v, want MouseX=0 MouseY=%d", s, PointerAbsRange)
	}
}

func TestParseStepMouseMissingComma(t *testing.T) {
	_, err := ParseStep("mouse:1")
	if err == nil {
		t.Fatal("ParseStep(\"mouse:1\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "<x>,<y>") {
		t.Errorf("err = %q, want it to say '<x>,<y>'", err)
	}
}

func TestParseStepMouseNonNumeric(t *testing.T) {
	cases := []string{"mouse:x,100", "mouse:100,x", "mouse:x"}
	for _, c := range cases {
		if _, err := ParseStep(c); err == nil {
			t.Errorf("ParseStep(%q): want error, got nil", c)
		}
	}
}

func TestParseStepMouseTooManyCommaFields(t *testing.T) {
	_, err := ParseStep("mouse:1,2,3")
	if err == nil {
		t.Fatal("ParseStep(\"mouse:1,2,3\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "<x>,<y>") {
		t.Errorf("err = %q, want it to say '<x>,<y>'", err)
	}
}

func TestParseStepMouseExtraColonField(t *testing.T) {
	_, err := ParseStep("mouse:1,2:3")
	if err == nil {
		t.Fatal("ParseStep(\"mouse:1,2:3\"): want error, got nil")
	}
}

func TestParseStepMouseOutOfRange(t *testing.T) {
	cases := []string{"mouse:-1,100", "mouse:100,-1", "mouse:32768,100", "mouse:100,32768"}
	for _, c := range cases {
		_, err := ParseStep(c)
		if err == nil {
			t.Errorf("ParseStep(%q): want error, got nil", c)
			continue
		}
		if !strings.Contains(err.Error(), "out of range") {
			t.Errorf("ParseStep(%q) err = %q, want it to say 'out of range'", c, err)
		}
	}
}

func TestParseStepClickDefault(t *testing.T) {
	s, err := ParseStep("click")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepClick || s.MouseButton != MouseLeft || s.HoldMs != DefaultHoldMs {
		t.Errorf("got %+v, want Kind=StepClick MouseButton=MouseLeft HoldMs=%d", s, DefaultHoldMs)
	}
}

func TestParseStepClickExplicitButton(t *testing.T) {
	s, err := ParseStep("click:left")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepClick || s.MouseButton != MouseLeft || s.HoldMs != DefaultHoldMs {
		t.Errorf("got %+v, want Kind=StepClick MouseButton=MouseLeft HoldMs=%d", s, DefaultHoldMs)
	}
}

func TestParseStepClickRightWithHold(t *testing.T) {
	s, err := ParseStep("click:right:120")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepClick || s.MouseButton != MouseRight || s.HoldMs != 120 {
		t.Errorf("got %+v, want Kind=StepClick MouseButton=MouseRight HoldMs=120", s)
	}
}

func TestParseStepClickUnknownButton(t *testing.T) {
	_, err := ParseStep("click:middle")
	if err == nil {
		t.Fatal("ParseStep(\"click:middle\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "unknown mouse button name") {
		t.Errorf("err = %q, want it to say 'unknown mouse button name'", err)
	}
}

func TestParseStepClickTooManyFields(t *testing.T) {
	_, err := ParseStep("click:left:100:extra")
	if err == nil {
		t.Fatal("ParseStep: want error, got nil")
	}
}

func TestStepExecuteMouseDispatchesToBackend(t *testing.T) {
	s, err := ParseStep("mouse:100,200")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackend{}
	if err := s.Execute(fb); err != nil {
		t.Fatalf("Execute: %v", err)
	}
	want := []string{"mouse 100,200"}
	if len(fb.calls) != len(want) || fb.calls[0] != want[0] {
		t.Errorf("calls = %v, want %v", fb.calls, want)
	}
}

func TestStepExecuteClickDispatchesToBackend(t *testing.T) {
	s, err := ParseStep("click:right:50")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackend{}
	if err := s.Execute(fb); err != nil {
		t.Fatalf("Execute: %v", err)
	}
	want := []string{"click Right"}
	if len(fb.calls) != len(want) || fb.calls[0] != want[0] {
		t.Errorf("calls = %v, want %v", fb.calls, want)
	}
}

func TestParseStepMouseRel(t *testing.T) {
	s, err := ParseStep("mouserel:100,-50")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepMouseRel || s.MouseDX != 100 || s.MouseDY != -50 {
		t.Errorf("got %+v, want Kind=StepMouseRel MouseDX=100 MouseDY=-50", s)
	}
}

func TestParseStepMouseRelBothNegative(t *testing.T) {
	s, err := ParseStep("mouserel:-1,2")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepMouseRel || s.MouseDX != -1 || s.MouseDY != 2 {
		t.Errorf("got %+v, want Kind=StepMouseRel MouseDX=-1 MouseDY=2", s)
	}
}

func TestParseStepMouseRelMissingComma(t *testing.T) {
	_, err := ParseStep("mouserel:1")
	if err == nil {
		t.Fatal("ParseStep(\"mouserel:1\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "<dx>,<dy>") {
		t.Errorf("err = %q, want it to say '<dx>,<dy>'", err)
	}
}

func TestParseStepMouseRelNonNumeric(t *testing.T) {
	cases := []string{"mouserel:x,1", "mouserel:1,x", "mouserel:x"}
	for _, c := range cases {
		if _, err := ParseStep(c); err == nil {
			t.Errorf("ParseStep(%q): want error, got nil", c)
		}
	}
}

func TestParseStepMouseRelTooManyCommaFields(t *testing.T) {
	_, err := ParseStep("mouserel:1,2,3")
	if err == nil {
		t.Fatal("ParseStep(\"mouserel:1,2,3\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "<dx>,<dy>") {
		t.Errorf("err = %q, want it to say '<dx>,<dy>'", err)
	}
}

func TestParseStepClickRelDefault(t *testing.T) {
	s, err := ParseStep("clickrel")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepClickRel || s.MouseButton != MouseLeft || s.HoldMs != DefaultHoldMs {
		t.Errorf("got %+v, want Kind=StepClickRel MouseButton=MouseLeft HoldMs=%d", s, DefaultHoldMs)
	}
}

func TestParseStepClickRelRightWithHold(t *testing.T) {
	s, err := ParseStep("clickrel:right:150")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepClickRel || s.MouseButton != MouseRight || s.HoldMs != 150 {
		t.Errorf("got %+v, want Kind=StepClickRel MouseButton=MouseRight HoldMs=150", s)
	}
}

func TestParseStepClickRelUnknownButton(t *testing.T) {
	_, err := ParseStep("clickrel:middle")
	if err == nil {
		t.Fatal("ParseStep(\"clickrel:middle\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "unknown mouse button name") {
		t.Errorf("err = %q, want it to say 'unknown mouse button name'", err)
	}
}

func TestStepExecuteMouseRelDispatchesToBackend(t *testing.T) {
	s, err := ParseStep("mouserel:5,-10")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackend{}
	if err := s.Execute(fb); err != nil {
		t.Fatalf("Execute: %v", err)
	}
	want := []string{"mouserel 5,-10"}
	if len(fb.calls) != len(want) || fb.calls[0] != want[0] {
		t.Errorf("calls = %v, want %v", fb.calls, want)
	}
}

func TestStepExecuteClickRelDispatchesToBackend(t *testing.T) {
	s, err := ParseStep("clickrel:right:50")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackend{}
	if err := s.Execute(fb); err != nil {
		t.Fatalf("Execute: %v", err)
	}
	want := []string{"clickrel Right"}
	if len(fb.calls) != len(want) || fb.calls[0] != want[0] {
		t.Errorf("calls = %v, want %v", fb.calls, want)
	}
}

func TestParseStepWait(t *testing.T) {
	s, err := ParseStep("wait:1500")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	if s.Kind != StepWait || s.WaitMs != 1500 {
		t.Errorf("got %+v, want Kind=StepWait WaitMs=1500", s)
	}
}

func TestParseStepUnknownKeyName(t *testing.T) {
	_, err := ParseStep("key:doesnotexist")
	if err == nil {
		t.Fatal("ParseStep: want error for unknown key name, got nil")
	}
	if !strings.Contains(err.Error(), "unknown key name") {
		t.Errorf("err = %q, want it to say 'unknown key name'", err)
	}
	// The whole point of refusing an unknown name is that the operator can
	// see what IS valid without going to read the source.
	if !strings.Contains(err.Error(), "enter") {
		t.Errorf("err = %q, want it to list valid names (e.g. 'enter')", err)
	}
}

func TestParseStepUnknownButtonName(t *testing.T) {
	_, err := ParseStep("btn:z")
	if err == nil {
		t.Fatal("ParseStep: want error for unknown button name, got nil")
	}
	if !strings.Contains(err.Error(), "unknown button name") {
		t.Errorf("err = %q, want it to say 'unknown button name'", err)
	}
}

func TestParseStepUnknownAxisName(t *testing.T) {
	_, err := ParseStep("axis:lz:0.5:100")
	if err == nil {
		t.Fatal("ParseStep: want error for unknown axis name, got nil")
	}
	if !strings.Contains(err.Error(), "unknown axis name") {
		t.Errorf("err = %q, want it to say 'unknown axis name'", err)
	}
}

func TestParseStepUnknownKind(t *testing.T) {
	_, err := ParseStep("bogus:foo")
	if err == nil {
		t.Fatal("ParseStep: want error for unknown step kind, got nil")
	}
	if !strings.Contains(err.Error(), "unknown step kind") {
		t.Errorf("err = %q, want it to say 'unknown step kind'", err)
	}
}

func TestParseStepMalformedDurationNotNumeric(t *testing.T) {
	cases := []string{"key:enter:soon", "btn:a:soon", "axis:lx:0.5:soon", "wait:soon"}
	for _, c := range cases {
		if _, err := ParseStep(c); err == nil {
			t.Errorf("ParseStep(%q): want error, got nil", c)
		}
	}
}

func TestParseStepMalformedDurationNegative(t *testing.T) {
	cases := []string{"key:enter:-1", "btn:a:-1", "axis:lx:0.5:-1", "wait:-1"}
	for _, c := range cases {
		if _, err := ParseStep(c); err == nil {
			t.Errorf("ParseStep(%q): want error, got nil", c)
		}
	}
}

func TestParseStepAxisOutOfRange(t *testing.T) {
	cases := []string{"axis:lx:1.5:100", "axis:lx:-1.01:100", "axis:lx:2:100"}
	for _, c := range cases {
		_, err := ParseStep(c)
		if err == nil {
			t.Errorf("ParseStep(%q): want error, got nil", c)
			continue
		}
		if !strings.Contains(err.Error(), "out of range") {
			t.Errorf("ParseStep(%q) err = %q, want it to say 'out of range'", c, err)
		}
	}
}

func TestParseStepAxisMalformedValue(t *testing.T) {
	if _, err := ParseStep("axis:lx:notanumber:100"); err == nil {
		t.Fatal("ParseStep: want error for non-numeric axis value, got nil")
	}
}

func TestParseStepChordExtraColonFieldRejected(t *testing.T) {
	_, err := ParseStep("chord:shift_r+f12:100")
	if err == nil {
		t.Fatal("ParseStep(\"chord:shift_r+f12:100\"): want error, got nil")
	}
	if !strings.Contains(err.Error(), "exactly 1 field") {
		t.Errorf("err = %q, want it to say 'exactly 1 field'", err)
	}
}

func TestParseStepWrongFieldCount(t *testing.T) {
	cases := []string{
		"key",                 // no name
		"key:enter:100:extra", // too many fields
		"btn",                 // no name
		"btn:a:100:extra",     // too many fields
		"axis:lx",             // missing value+duration
		"axis:lx:0.5",         // missing duration
		"axis:lx:0.5:100:x",   // too many fields
		"wait",                // no value
		"wait:100:extra",      // too many fields
	}
	for _, c := range cases {
		if _, err := ParseStep(c); err == nil {
			t.Errorf("ParseStep(%q): want error, got nil", c)
		}
	}
}

func TestParseStepEmpty(t *testing.T) {
	if _, err := ParseStep(""); err == nil {
		t.Fatal("ParseStep(\"\"): want error, got nil")
	}
}

func TestParseStepsEmptyList(t *testing.T) {
	if _, err := ParseSteps(nil); err == nil {
		t.Fatal("ParseSteps(nil): want error, got nil")
	}
	if _, err := ParseSteps([]string{}); err == nil {
		t.Fatal("ParseSteps([]string{}): want error, got nil")
	}
}

func TestParseStepsOrderAndCount(t *testing.T) {
	steps, err := ParseSteps([]string{"key:enter", "btn:a:50", "axis:lx:0.5:300", "wait:100"})
	if err != nil {
		t.Fatalf("ParseSteps: %v", err)
	}
	if len(steps) != 4 {
		t.Fatalf("len(steps) = %d, want 4", len(steps))
	}
	kinds := []StepKind{StepKey, StepButton, StepAxis, StepWait}
	for i, k := range kinds {
		if steps[i].Kind != k {
			t.Errorf("steps[%d].Kind = %v, want %v", i, steps[i].Kind, k)
		}
	}
}

func TestParseStepsStopsAtFirstError(t *testing.T) {
	_, err := ParseSteps([]string{"key:enter", "key:bogus", "btn:a"})
	if err == nil {
		t.Fatal("ParseSteps: want error, got nil")
	}
	if !strings.Contains(err.Error(), "step 2") {
		t.Errorf("err = %q, want it to identify step 2 (1-indexed)", err)
	}
}

func TestStepExecuteDispatchesToBackend(t *testing.T) {
	steps, err := ParseSteps([]string{"key:enter", "btn:a", "axis:lx:0.5:10", "wait:10"})
	if err != nil {
		t.Fatalf("ParseSteps: %v", err)
	}
	fb := &fakeBackend{}
	for _, s := range steps {
		if err := s.Execute(fb); err != nil {
			t.Fatalf("Execute(%q): %v", s.Raw(), err)
		}
	}
	want := []string{"key Enter", "btn A", "axis LeftX", "wait"}
	if len(fb.calls) != len(want) {
		t.Fatalf("calls = %v, want %v", fb.calls, want)
	}
	for i, w := range want {
		if fb.calls[i] != w {
			t.Errorf("calls[%d] = %q, want %q", i, fb.calls[i], w)
		}
	}
}

func TestStepExecuteChordDispatchesDownThenUpInReverseOrder(t *testing.T) {
	s, err := ParseStep("chord:shift_r+f12")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackend{}
	if err := s.Execute(fb); err != nil {
		t.Fatalf("Execute(%q): %v", s.Raw(), err)
	}
	want := []string{"down ShiftR", "down F12", "wait", "up F12", "up ShiftR"}
	if len(fb.calls) != len(want) {
		t.Fatalf("calls = %v, want %v", fb.calls, want)
	}
	for i, w := range want {
		if fb.calls[i] != w {
			t.Errorf("calls[%d] = %q, want %q", i, fb.calls[i], w)
		}
	}
}

func TestStepExecuteChordThreeKeysPressAndReleaseOrder(t *testing.T) {
	s, err := ParseStep("chord:ctrl_l+shift_l+f1")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackend{}
	if err := s.Execute(fb); err != nil {
		t.Fatalf("Execute(%q): %v", s.Raw(), err)
	}
	want := []string{"down CtrlL", "down ShiftL", "down F1", "wait", "up F1", "up ShiftL", "up CtrlL"}
	if len(fb.calls) != len(want) {
		t.Fatalf("calls = %v, want %v", fb.calls, want)
	}
	for i, w := range want {
		if fb.calls[i] != w {
			t.Errorf("calls[%d] = %q, want %q", i, fb.calls[i], w)
		}
	}
}

// fakeBackendFailOnDown fails a specific KeyDown call by index (0-based,
// across just the down calls) and otherwise behaves like fakeBackend - used
// to prove executeChord releases already-pressed keys rather than leaving
// them stuck down when a later KeyDown in the same chord fails.
type fakeBackendFailOnDown struct {
	fakeBackend
	failDownAt int
	downCount  int
}

func (f *fakeBackendFailOnDown) KeyDown(code KeyCode) error {
	f.calls = append(f.calls, "down "+code.String())
	if f.downCount == f.failDownAt {
		f.downCount++
		return errBoom
	}
	f.downCount++
	return nil
}

func (f *fakeBackendFailOnDown) KeyUp(code KeyCode) error {
	f.calls = append(f.calls, "up "+code.String())
	return nil
}

func TestStepExecuteChordReleasesAlreadyPressedKeysOnDownFailure(t *testing.T) {
	s, err := ParseStep("chord:ctrl_l+shift_l+f1")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackendFailOnDown{failDownAt: 1} // fail on the 2nd KeyDown (ShiftL)
	err = s.Execute(fb)
	if err == nil {
		t.Fatal("Execute: want error, got nil")
	}
	// CtrlL was pressed before ShiftL failed - it must be released, and F1
	// must never be pressed at all.
	want := []string{"down CtrlL", "down ShiftL", "up CtrlL"}
	if len(fb.calls) != len(want) {
		t.Fatalf("calls = %v, want %v", fb.calls, want)
	}
	for i, w := range want {
		if fb.calls[i] != w {
			t.Errorf("calls[%d] = %q, want %q", i, fb.calls[i], w)
		}
	}
}

func TestStepExecutePropagatesBackendError(t *testing.T) {
	s, err := ParseStep("key:enter")
	if err != nil {
		t.Fatalf("ParseStep: %v", err)
	}
	fb := &fakeBackend{err: errBoom}
	if err := s.Execute(fb); err != errBoom {
		t.Errorf("Execute: err = %v, want errBoom", err)
	}
}

func TestStepDescribe(t *testing.T) {
	cases := map[string]string{
		"key:enter":         "key Enter (hold 80ms)",
		"btn:a:150":         "btn A (hold 150ms)",
		"axis:lx:0.5:300":   "axis LeftX -> 0.50 (hold 300ms, then neutral)",
		"chord:shift_r+f12": "chord ShiftR+F12 (hold 80ms, release in reverse order)",
		"wait:1500":         "wait 1500ms",
		"mouse:100,200":     "mouse -> (100,200)",
		"click:right:50":    "click Right (hold 50ms)",
		"mouserel:100,-50":  "mouserel -> (100,-50)",
		"clickrel:right:50": "clickrel Right (hold 50ms)",
	}
	for raw, want := range cases {
		s, err := ParseStep(raw)
		if err != nil {
			t.Fatalf("ParseStep(%q): %v", raw, err)
		}
		if got := s.Describe(); got != want {
			t.Errorf("Describe(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestKeyNamesCoverAllKeyCodes(t *testing.T) {
	for k := range keyEvdevCodes {
		if !keyCodeHasName(k) {
			t.Errorf("KeyCode %s has no entry in keyByNameMap", k)
		}
	}
	for name, k := range keyByNameMap {
		got, ok := keyByName(name)
		if !ok || got != k {
			t.Errorf("keyByName(%q) = %v, %v; want %v, true", name, got, ok, k)
		}
	}
}

func TestButtonNamesCoverAllButtons(t *testing.T) {
	for b := range buttonEvdevCodes {
		if !buttonHasName(b) {
			t.Errorf("Button %s has no entry in buttonByNameMap", b)
		}
	}
}

func TestAxisNamesCoverAllAxes(t *testing.T) {
	for a := range axisEvdevCodes {
		if !axisHasName(a) {
			t.Errorf("Axis %s has no entry in axisByNameMap", a)
		}
	}
}

func keyCodeHasName(k KeyCode) bool {
	for _, v := range keyByNameMap {
		if v == k {
			return true
		}
	}
	return false
}

func buttonHasName(b Button) bool {
	for _, v := range buttonByNameMap {
		if v == b {
			return true
		}
	}
	return false
}

func axisHasName(a Axis) bool {
	for _, v := range axisByNameMap {
		if v == a {
			return true
		}
	}
	return false
}

var errBoom = &boomError{}

type boomError struct{}

func (*boomError) Error() string { return "boom" }
