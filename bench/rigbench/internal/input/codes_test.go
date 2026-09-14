package input

import "testing"

// TestEvdevCodesMatchKernelHeader pins every KeyCode/Button/Axis mapping
// against the exact values read off a real copy of
// linux/input-event-codes.h (see codes.go's doc comment for where). A wrong
// code here would compile fine, pass every other test, and silently send
// the wrong key or button on real hardware - this test exists specifically
// to catch that, since nothing else in this package would notice.
func TestEvdevCodesMatchKernelHeader(t *testing.T) {
	keyWant := map[KeyCode]uint16{
		KeyEscape: 1,
		KeyTab:    15,
		KeyW:      17,
		KeyA:      30,
		KeyS:      31,
		KeyD:      32,
		KeyEnter:  28,
		KeySpace:  57,
		KeyUp:     103,
		KeyLeft:   105,
		KeyRight:  106,
		KeyDown:   108,

		// Function keys - note F11/F12 are NOT contiguous with F1-F10 (they
		// sit at 87/88, not 69/70). This gap is exactly the kind of thing a
		// "guessed" mapping would get wrong silently.
		KeyF1:  59,
		KeyF2:  60,
		KeyF3:  61,
		KeyF4:  62,
		KeyF5:  63,
		KeyF6:  64,
		KeyF7:  65,
		KeyF8:  66,
		KeyF9:  67,
		KeyF10: 68,
		KeyF11: 87,
		KeyF12: 88,

		// Modifiers - left/right are genuinely different codes, not the
		// same code reused.
		KeyShiftL: 42,
		KeyShiftR: 54,
		KeyCtrlL:  29,
		KeyCtrlR:  97,
		KeyAltL:   56,
		KeyAltR:   100,
		KeyMetaL:  125,
		KeyMetaR:  126,

		// Number row - KEY_0 is 11, not 0, and not adjacent to KEY_9 (10).
		Key0: 11,
		Key1: 2,
		Key2: 3,
		Key3: 4,
		Key4: 5,
		Key5: 6,
		Key6: 7,
		Key7: 8,
		Key8: 9,
		Key9: 10,

		// Remaining letters (W/A/S/D already pinned above).
		KeyB: 48,
		KeyC: 46,
		KeyE: 18,
		KeyF: 33,
		KeyG: 34,
		KeyH: 35,
		KeyI: 23,
		KeyJ: 36,
		KeyK: 37,
		KeyL: 38,
		KeyM: 50,
		KeyN: 49,
		KeyO: 24,
		KeyP: 25,
		KeyQ: 16,
		KeyR: 19,
		KeyT: 20,
		KeyU: 22,
		KeyV: 47,
		KeyX: 45,
		KeyY: 21,
		KeyZ: 44,
	}
	for code, want := range keyWant {
		got, ok := keyEvdevCodes[code]
		if !ok {
			t.Errorf("keyEvdevCodes missing entry for %v", code)
			continue
		}
		if got != want {
			t.Errorf("keyEvdevCodes[%v] = %#x, want %#x", code, got, want)
		}
	}
	if len(keyEvdevCodes) != len(keyWant) {
		t.Errorf("keyEvdevCodes has %d entries, want %d - an untested code slipped in", len(keyEvdevCodes), len(keyWant))
	}

	// BTN_X/BTN_Y are aliases for BTN_NORTH/BTN_WEST (0x133/0x134), NOT the
	// values sequentially after BTN_A/BTN_B (0x130/0x131) - BTN_C (0x132)
	// occupies the gap unused. This is the single easiest evdev mapping
	// mistake to make and exactly the "wrong code silently sends the wrong
	// key" case the brief calls out, so it gets pinned explicitly.
	buttonWant := map[Button]uint16{
		ButtonA:             0x130,
		ButtonB:             0x131,
		ButtonX:             0x133,
		ButtonY:             0x134,
		ButtonShoulderLeft:  0x136,
		ButtonShoulderRight: 0x137,
		// ButtonTriggerLeft/Right's DIGITAL code, BTN_TL2/BTN_TR2 - they sit
		// directly between ButtonShoulderRight (0x137) and ButtonSelect
		// (0x13a), the same kind of non-obvious gap as BTN_C being skipped
		// between BTN_B and BTN_X above.
		ButtonTriggerLeft:  0x138,
		ButtonTriggerRight: 0x139,
		ButtonSelect:       0x13a,
		ButtonStart:        0x13b,
		ButtonDPadUp:       0x220,
		ButtonDPadDown:     0x221,
		ButtonDPadLeft:     0x222,
		ButtonDPadRight:    0x223,
	}
	for b, want := range buttonWant {
		got, ok := buttonEvdevCodes[b]
		if !ok {
			t.Errorf("buttonEvdevCodes missing entry for %v", b)
			continue
		}
		if got != want {
			t.Errorf("buttonEvdevCodes[%v] = %#x, want %#x", b, got, want)
		}
	}
	if len(buttonEvdevCodes) != len(buttonWant) {
		t.Errorf("buttonEvdevCodes has %d entries, want %d - an untested code slipped in", len(buttonEvdevCodes), len(buttonWant))
	}

	axisWant := map[Axis]uint16{
		AxisLeftX:  0x00,
		AxisLeftY:  0x01,
		AxisRightX: 0x03,
		AxisRightY: 0x04,
	}
	for a, want := range axisWant {
		got, ok := axisEvdevCodes[a]
		if !ok {
			t.Errorf("axisEvdevCodes missing entry for %v", a)
			continue
		}
		if got != want {
			t.Errorf("axisEvdevCodes[%v] = %#x, want %#x", a, got, want)
		}
	}
	if len(axisEvdevCodes) != len(axisWant) {
		t.Errorf("axisEvdevCodes has %d entries, want %d - an untested code slipped in", len(axisEvdevCodes), len(axisWant))
	}

	// ABS_Z/ABS_RZ - the triggers' ANALOG code (see triggerAxisEvdevCodes in
	// codes.go), keyed by Button rather than Axis. 0x02/0x05 slot the
	// triggers in as a third axis alongside each stick's X/Y pair
	// (ABS_X=0,ABS_Y=1,ABS_Z=2, ABS_RX=3,ABS_RY=4,ABS_RZ=5), not off in some
	// separate numbering - exactly the kind of detail a guessed mapping
	// would get wrong.
	triggerAxisWant := map[Button]uint16{
		ButtonTriggerLeft:  0x02,
		ButtonTriggerRight: 0x05,
	}
	for b, want := range triggerAxisWant {
		got, ok := triggerAxisEvdevCodes[b]
		if !ok {
			t.Errorf("triggerAxisEvdevCodes missing entry for %v", b)
			continue
		}
		if got != want {
			t.Errorf("triggerAxisEvdevCodes[%v] = %#x, want %#x", b, got, want)
		}
	}
	if len(triggerAxisEvdevCodes) != len(triggerAxisWant) {
		t.Errorf("triggerAxisEvdevCodes has %d entries, want %d - an untested code slipped in", len(triggerAxisEvdevCodes), len(triggerAxisWant))
	}

	// BTN_LEFT == BTN_MOUSE == 0x110 (the CAP_POINTER capability the absolute
	// pointer device advertises) and BTN_RIGHT == 0x111.
	mouseButtonWant := map[MouseButton]uint16{
		MouseLeft:  0x110,
		MouseRight: 0x111,
	}
	for b, want := range mouseButtonWant {
		got, ok := mouseButtonEvdevCodes[b]
		if !ok {
			t.Errorf("mouseButtonEvdevCodes missing entry for %v", b)
			continue
		}
		if got != want {
			t.Errorf("mouseButtonEvdevCodes[%v] = %#x, want %#x", b, got, want)
		}
	}
	if len(mouseButtonEvdevCodes) != len(mouseButtonWant) {
		t.Errorf("mouseButtonEvdevCodes has %d entries, want %d - an untested code slipped in", len(mouseButtonEvdevCodes), len(mouseButtonWant))
	}
}

// TestButtonCodesAreEVKeyNamespace guards a specific, non-obvious fact: on
// Linux, gamepad buttons are NOT a separate event type from keyboard keys -
// BTN_* and KEY_* codes both live under EV_KEY. A backend that put buttons
// under some other event type (a plausible mistake for someone modeling
// "keyboard" vs "gamepad" as different kinds of input) would fail to
// register with UI_SET_KEYBIT and the button would never work. This test
// can't reach the ioctl layer (that's Linux-only), but it does pin that no
// button code collides with a key code - if the two tables shared a
// namespace by accident, this would catch a duplicate.
func TestButtonCodesAreEVKeyNamespace(t *testing.T) {
	seen := map[uint16]string{}
	for code := range keyEvdevCodes {
		seen[keyEvdevCodes[code]] = "key"
	}
	for b, code := range buttonEvdevCodes {
		if owner, ok := seen[code]; ok {
			t.Errorf("button %v code %#x collides with a %s code - would send the wrong input", b, code, owner)
		}
	}
}
