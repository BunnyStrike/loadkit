package input

// Linux evdev event codes. These are kernel UAPI constants from
// linux/input-event-codes.h - a stable ABI that hasn't changed in decades,
// but golang.org/x/sys/unix does not define them (it only carries the
// generic event *type* constants EV_KEY/EV_ABS/EV_SYN, not the individual
// KEY_*/BTN_*/ABS_* codes), so they are hand-transcribed here.
//
// Every value below was cross-checked against a real copy of the kernel
// header rather than recalled - Android NDK ships linux/input-event-codes.h
// verbatim in its sysroot (.../ndk/<ver>/toolchains/llvm/prebuilt/*/sysroot/
// usr/include/linux/input-event-codes.h), which was present on the machine
// this package was written on. That is the source of truth for every number
// in the two tables below; TestEvdevCodesMatchKernelHeader pins them.
//
// This file has no build tag on purpose: the codes are just integers, and
// keeping them platform-independent means the mapping test that guards
// against "wrong code silently sends the wrong key" runs on every platform
// (including this project's own dev machine, which is not Linux and cannot
// build the //go:build linux backend at all).
const (
	evKeyEsc   = 1
	evKeyTab   = 15
	evKeyEnter = 28
	evKeySpace = 57
	evKeyW     = 17
	evKeyA     = 30
	evKeyS     = 31
	evKeyD     = 32
	evKeyUp    = 103
	evKeyLeft  = 105
	evKeyRight = 106
	evKeyDown  = 108

	// Function keys. Not a contiguous run past F10 - F11/F12 sit at 87/88,
	// not 69/70 - which is exactly the kind of gap that makes "just add 1"
	// the wrong move; these are transcribed straight from the header, same
	// as everything else in this file.
	evKeyF1  = 59
	evKeyF2  = 60
	evKeyF3  = 61
	evKeyF4  = 62
	evKeyF5  = 63
	evKeyF6  = 64
	evKeyF7  = 65
	evKeyF8  = 66
	evKeyF9  = 67
	evKeyF10 = 68
	evKeyF11 = 87
	evKeyF12 = 88

	// Modifiers.
	evKeyLeftShift  = 42
	evKeyRightShift = 54
	evKeyLeftCtrl   = 29
	evKeyRightCtrl  = 97
	evKeyLeftAlt    = 56
	evKeyRightAlt   = 100
	evKeyLeftMeta   = 125
	evKeyRightMeta  = 126

	// Number row (top row, not the numpad).
	evKey0 = 11
	evKey1 = 2
	evKey2 = 3
	evKey3 = 4
	evKey4 = 5
	evKey5 = 6
	evKey6 = 7
	evKey7 = 8
	evKey8 = 9
	evKey9 = 10

	// The rest of the alphabet - W/A/S/D are already above.
	evKeyB = 48
	evKeyC = 46
	evKeyE = 18
	evKeyF = 33
	evKeyG = 34
	evKeyH = 35
	evKeyI = 23
	evKeyJ = 36
	evKeyK = 37
	evKeyL = 38
	evKeyM = 50
	evKeyN = 49
	evKeyO = 24
	evKeyP = 25
	evKeyQ = 16
	evKeyR = 19
	evKeyT = 20
	evKeyU = 22
	evKeyV = 47
	evKeyX = 45
	evKeyY = 21
	evKeyZ = 44

	// Gamepad buttons are, perhaps surprisingly, EV_KEY codes too - not a
	// separate event type. BTN_X/BTN_Y are aliases for BTN_NORTH/BTN_WEST
	// (0x133/0x134), not the numerically-next codes after BTN_A/BTN_B -
	// BTN_C (0x132) sits unused in between. Getting this wrong is exactly
	// the "wrong code silently sends the wrong key" failure the brief warns
	// about, so it's worth spelling out explicitly rather than assuming a
	// sequential A/B/X/Y layout.
	btnSouth = 0x130 // A - also BTN_GAMEPAD (same numeric code); see setupGamepad
	btnEast  = 0x131 // B
	btnNorth = 0x133 // X (BTN_C == 0x132 is skipped)
	btnWest  = 0x134 // Y
	btnTL    = 0x136 // left shoulder
	btnTR    = 0x137 // right shoulder
	btnSel   = 0x13a
	btnStart = 0x13b

	// btnTL2/btnTR2 are BTN_TL2/BTN_TR2 - the DIGITAL trigger buttons a real
	// pad also reports alongside its analog LT/RT (see absZ/absRZ below).
	// Like btnTL/btnTR above, these sit right after the face buttons rather
	// than being adjacent to btnSel/btnStart - 0x138/0x139 fall directly
	// between btnTR (0x137) and btnSel (0x13a), which is exactly the kind of
	// gap a guessed mapping would miss.
	btnTL2 = 0x138
	btnTR2 = 0x139

	btnDPadUp    = 0x220
	btnDPadDown  = 0x221
	btnDPadLeft  = 0x222
	btnDPadRight = 0x223

	// btnLeft is BTN_LEFT, which is numerically identical to BTN_MOUSE - the
	// evdev code the absolute pointer device (backend_uinput_linux.go's
	// setupPointer) registers so libinput classifies it as CAP_POINTER. This
	// is the same capability whose absence made libinput reject the old
	// combined keyboard+gamepad device (see backend_uinput_linux.go's
	// package doc) - here it's advertised on purpose, on a device that is
	// meant to be seen as a pointer.
	btnLeft = 0x110
	// btnRight is BTN_RIGHT (0x111 == BTN_LEFT+1), the pointer's secondary
	// button, wired so `click:right` is actually executable rather than
	// parsing then failing at the backend (see mouseButtonEvdevCodes).
	btnRight = 0x111
	// btnTouch is BTN_TOUCH (0x14a). Because the pointer device is
	// INPUT_PROP_DIRECT, libinput classifies it as a TOUCHSCREEN and registers a
	// click only when contact is signalled via BTN_TOUCH - a bare BTN_LEFT at an
	// absolute position moves the cursor but does NOT activate a button (verified
	// on hardware 2026-07-24). MouseClick therefore wraps the button press in a
	// BTN_TOUCH contact envelope so the tap lands as a real click.
	btnTouch = 0x14a

	absX  = 0x00 // left stick X
	absY  = 0x01 // left stick Y
	absRX = 0x03 // right stick X
	absRY = 0x04 // right stick Y

	// absZ/absRZ are ABS_Z/ABS_RZ - the ANALOG trigger axes a real Xbox-
	// layout pad reports LT/RT on. They sit inside the same left-stick/
	// right-stick numbering (ABS_X=0,ABS_Y=1,ABS_Z=2, ABS_RX=3,ABS_RY=4,
	// ABS_RZ=5) rather than off in the button range - "Z"/"RZ" name a third
	// axis per stick group, which is exactly what a trigger is: on a real
	// pad it physically shares its analog stick's potentiometer wiring
	// convention, unlike btnTL2/btnTR2 above which are a wholly separate
	// EV_KEY code. See triggerAxisEvdevCodes below for how this package
	// wires them, and setupGamepad/uinputDeviceSpec (backend_uinput_linux.go/
	// wire.go) for why they need their OWN unsigned absinfo range
	// rather than reusing axisRange's signed, centered one.
	absZ  = 0x02
	absRZ = 0x05

	// relX/relY are REL_X/REL_Y from linux/input-event-codes.h - the
	// EV_REL axis codes the relative mouse device (setupRelMouse in
	// backend_uinput_linux.go) reports motion deltas on. They share the
	// same numeric values as absX/absY (0x00/0x01) because ABS_X/ABS_Y and
	// REL_X/REL_Y are independent code spaces keyed off the event *type*
	// (EV_ABS vs EV_REL) - reusing the numbers is correct, not a collision.
	relX = 0x00 // REL_X
	relY = 0x01 // REL_Y

	// synReport is SYN_REPORT from linux/input-event-codes.h - not defined
	// by golang.org/x/sys/unix (which only carries the event *type*
	// EV_SYN, via unix.EV_SYN). It must follow every event write to flush
	// it as one atomic report to userspace.
	synReport = 0
)

// keyEvdevCodes maps every KeyCode this package defines to its evdev code.
var keyEvdevCodes = map[KeyCode]uint16{
	KeyUp:     evKeyUp,
	KeyDown:   evKeyDown,
	KeyLeft:   evKeyLeft,
	KeyRight:  evKeyRight,
	KeyEnter:  evKeyEnter,
	KeyEscape: evKeyEsc,
	KeyTab:    evKeyTab,
	KeySpace:  evKeySpace,
	KeyW:      evKeyW,
	KeyA:      evKeyA,
	KeyS:      evKeyS,
	KeyD:      evKeyD,

	KeyF1:  evKeyF1,
	KeyF2:  evKeyF2,
	KeyF3:  evKeyF3,
	KeyF4:  evKeyF4,
	KeyF5:  evKeyF5,
	KeyF6:  evKeyF6,
	KeyF7:  evKeyF7,
	KeyF8:  evKeyF8,
	KeyF9:  evKeyF9,
	KeyF10: evKeyF10,
	KeyF11: evKeyF11,
	KeyF12: evKeyF12,

	KeyShiftL: evKeyLeftShift,
	KeyShiftR: evKeyRightShift,
	KeyCtrlL:  evKeyLeftCtrl,
	KeyCtrlR:  evKeyRightCtrl,
	KeyAltL:   evKeyLeftAlt,
	KeyAltR:   evKeyRightAlt,
	KeyMetaL:  evKeyLeftMeta,
	KeyMetaR:  evKeyRightMeta,

	Key0: evKey0,
	Key1: evKey1,
	Key2: evKey2,
	Key3: evKey3,
	Key4: evKey4,
	Key5: evKey5,
	Key6: evKey6,
	Key7: evKey7,
	Key8: evKey8,
	Key9: evKey9,

	KeyB: evKeyB,
	KeyC: evKeyC,
	KeyE: evKeyE,
	KeyF: evKeyF,
	KeyG: evKeyG,
	KeyH: evKeyH,
	KeyI: evKeyI,
	KeyJ: evKeyJ,
	KeyK: evKeyK,
	KeyL: evKeyL,
	KeyM: evKeyM,
	KeyN: evKeyN,
	KeyO: evKeyO,
	KeyP: evKeyP,
	KeyQ: evKeyQ,
	KeyR: evKeyR,
	KeyT: evKeyT,
	KeyU: evKeyU,
	KeyV: evKeyV,
	KeyX: evKeyX,
	KeyY: evKeyY,
	KeyZ: evKeyZ,
}

// buttonEvdevCodes maps every Button this package defines to its evdev
// code. Buttons are EV_KEY codes (see the comment on btnSouth above).
// ButtonTriggerLeft/ButtonTriggerRight map to their DIGITAL code
// (btnTL2/btnTR2) here - the ANALOG side of a trigger press is a separate
// concern, handled by triggerAxisEvdevCodes below and emitted alongside the
// digital code by Uinput's Button (backend_uinput_linux.go).
var buttonEvdevCodes = map[Button]uint16{
	ButtonA:             btnSouth,
	ButtonB:             btnEast,
	ButtonX:             btnNorth,
	ButtonY:             btnWest,
	ButtonDPadUp:        btnDPadUp,
	ButtonDPadDown:      btnDPadDown,
	ButtonDPadLeft:      btnDPadLeft,
	ButtonDPadRight:     btnDPadRight,
	ButtonStart:         btnStart,
	ButtonSelect:        btnSel,
	ButtonShoulderLeft:  btnTL,
	ButtonShoulderRight: btnTR,
	ButtonTriggerLeft:   btnTL2,
	ButtonTriggerRight:  btnTR2,
}

// axisEvdevCodes maps every Axis this package defines to its evdev ABS_*
// code. This is the sticks only (input.go's Axis enum / step.go's `axis:`
// tokens) - the trigger axes are a different concern, keyed off Button
// rather than Axis, and live in triggerAxisEvdevCodes below.
var axisEvdevCodes = map[Axis]uint16{
	AxisLeftX:  absX,
	AxisLeftY:  absY,
	AxisRightX: absRX,
	AxisRightY: absRY,
}

// triggerAxisEvdevCodes maps each trigger Button to the ANALOG ABS_* code
// it must also emit alongside its digital btnTL2/btnTR2 press (see
// buttonEvdevCodes above and Button's doc comment in input.go for why a
// trigger press is dual digital+analog). Deliberately keyed by Button, not
// folded into axisEvdevCodes: the sticks' Axis enum is driven by
// step.go's `axis:` token and Backend.Axis (move-and-hold-then-neutral
// semantics), while a trigger is driven by `btn:`/Backend.Button
// (press-and-release semantics) - the trigger's analog value is a
// side-effect of that button press, not an independently addressable axis.
var triggerAxisEvdevCodes = map[Button]uint16{
	ButtonTriggerLeft:  absZ,
	ButtonTriggerRight: absRZ,
}

// mouseButtonEvdevCodes maps every MouseButton this package defines to its
// evdev code. Both buttons are registered on the pointer device
// (backend_uinput_linux.go's setupPointer registers BTN_LEFT and BTN_RIGHT via
// UI_SET_KEYBIT), so every MouseButton that parses is also executable - keeping
// the "a step that parses can always run" invariant step.go's Step relies on
// (a `click:right` must not parse+describe successfully only to fail mid-run).
var mouseButtonEvdevCodes = map[MouseButton]uint16{
	MouseLeft:  btnLeft,
	MouseRight: btnRight,
}
