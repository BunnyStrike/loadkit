package input

import "testing"

// TestClampAxisRestrictsOutOfRangeValues guards the requirement that a
// value outside what a real analog stick can produce never reaches a
// Backend unclamped - Axis's wire format is a bounded integer, so an
// unclamped extreme would either overflow or send a value no real
// controller could ever generate.
func TestClampAxisRestrictsOutOfRangeValues(t *testing.T) {
	cases := []struct {
		in, want float64
	}{
		{0, 0},
		{1, 1},
		{-1, -1},
		{0.5, 0.5},
		{-0.5, -0.5},
		{1.5, 1},
		{-1.5, -1},
		{1000, 1},
		{-1000, -1},
	}
	for _, c := range cases {
		if got := ClampAxis(c.in); got != c.want {
			t.Errorf("ClampAxis(%v) = %v, want %v", c.in, got, c.want)
		}
	}
}

// TestClampAbsRestrictsOutOfRangeValues guards the requirement that an
// absolute pointer coordinate outside [0, PointerAbsRange] never reaches a
// Backend unclamped - the same reasoning as ClampAxis above, but for the
// pointer's unsigned range.
func TestClampAbsRestrictsOutOfRangeValues(t *testing.T) {
	cases := []struct {
		in, want int
	}{
		{0, 0},
		{1, 1},
		{PointerAbsRange, PointerAbsRange},
		{PointerAbsRange - 1, PointerAbsRange - 1},
		{-1, 0},
		{-1000, 0},
		{PointerAbsRange + 1, PointerAbsRange},
		{1000000, PointerAbsRange},
	}
	for _, c := range cases {
		if got := ClampAbs(c.in); got != c.want {
			t.Errorf("ClampAbs(%v) = %v, want %v", c.in, got, c.want)
		}
	}
}

func TestMouseButtonStringNamesEveryConstant(t *testing.T) {
	buttons := []MouseButton{MouseLeft, MouseRight}
	seen := map[string]bool{}
	for _, b := range buttons {
		s := b.String()
		if s == "" {
			t.Errorf("MouseButton(%d).String() is empty", int(b))
		}
		if seen[s] {
			t.Errorf("MouseButton %q printed by more than one constant", s)
		}
		seen[s] = true
	}
}

func TestMouseButtonStringUnknownFallback(t *testing.T) {
	got := MouseButton(99).String()
	if got != "MouseButton(99)" {
		t.Errorf("MouseButton(99).String() = %q, want %q", got, "MouseButton(99)")
	}
}

func TestKeyCodeStringNamesEveryConstant(t *testing.T) {
	codes := []KeyCode{
		KeyUp, KeyDown, KeyLeft, KeyRight, KeyEnter, KeyEscape, KeyTab, KeySpace, KeyW, KeyA, KeyS, KeyD,
		KeyF1, KeyF2, KeyF3, KeyF4, KeyF5, KeyF6, KeyF7, KeyF8, KeyF9, KeyF10, KeyF11, KeyF12,
		KeyShiftL, KeyShiftR, KeyCtrlL, KeyCtrlR, KeyAltL, KeyAltR, KeyMetaL, KeyMetaR,
		Key0, Key1, Key2, Key3, Key4, Key5, Key6, Key7, Key8, Key9,
		KeyB, KeyC, KeyE, KeyF, KeyG, KeyH, KeyI, KeyJ, KeyK, KeyL, KeyM, KeyN, KeyO, KeyP, KeyQ, KeyR, KeyT, KeyU, KeyV, KeyX, KeyY, KeyZ,
	}
	seen := map[string]bool{}
	for _, c := range codes {
		s := c.String()
		if s == "" {
			t.Errorf("KeyCode(%d).String() is empty", int(c))
		}
		if seen[s] {
			t.Errorf("KeyCode %q printed by more than one constant", s)
		}
		seen[s] = true
	}
}

func TestButtonStringNamesEveryConstant(t *testing.T) {
	buttons := []Button{
		ButtonA, ButtonB, ButtonX, ButtonY,
		ButtonDPadUp, ButtonDPadDown, ButtonDPadLeft, ButtonDPadRight,
		ButtonStart, ButtonSelect, ButtonShoulderLeft, ButtonShoulderRight,
		ButtonTriggerLeft, ButtonTriggerRight,
	}
	seen := map[string]bool{}
	for _, b := range buttons {
		s := b.String()
		if s == "" {
			t.Errorf("Button(%d).String() is empty", int(b))
		}
		if seen[s] {
			t.Errorf("Button %q printed by more than one constant", s)
		}
		seen[s] = true
	}
}

func TestAxisStringNamesEveryConstant(t *testing.T) {
	axes := []Axis{AxisLeftX, AxisLeftY, AxisRightX, AxisRightY}
	seen := map[string]bool{}
	for _, a := range axes {
		s := a.String()
		if s == "" {
			t.Errorf("Axis(%d).String() is empty", int(a))
		}
		if seen[s] {
			t.Errorf("Axis %q printed by more than one constant", s)
		}
		seen[s] = true
	}
}

// var declarations rather than a runtime check: this fails to compile, not
// just to test, if Manual stops satisfying Backend.
var (
	_ Backend = (*Manual)(nil)
)
