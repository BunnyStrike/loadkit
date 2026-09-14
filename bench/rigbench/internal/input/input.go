// Package input synthesises keyboard and gamepad input so a route can drive
// a menu-gated benchmark unattended. Every benchmark found on the operator's
// machine so far is menu-gated - Cyberpunk 2077's is a UI flow behind a
// confirmation dialog, Alien: Isolation's only command-line switch is
// -forcepack - so there is no way to start one without either a human at the
// controls or something pretending to be one. The settings ladder is 10
// rungs x 3 passes = 30 runs per game, which is only viable unattended.
//
// This package defines the Backend contract and two implementations:
//
//   - Uinput (Linux only, backend_uinput_linux.go): a kernel-level virtual
//     input device. It works under gamescope and Wayland, where X11 tools
//     like xdotool do not, because it operates below the compositor.
//   - Manual (backend_manual.go, every platform): performs no input at all
//     and instead prints what a human should physically do. A route written
//     once against Backend is replayable by hand for a title nobody has
//     scripted yet (plan §A4b: "manual + import ... stays permanently as
//     the fallback").
//
// Route scripting and wiring a Backend into the plan executor are deliberate
// non-goals here (spec 2026-07-22-rigbench-p1.md §A4b) - this package only
// has to give that future work a solid, tested interface to build on.
package input

import "fmt"

// KeyCode identifies a keyboard key a menu-navigation route may press. The
// set is deliberately small - only what driving a settings menu or a
// benchmark's confirmation dialog plausibly needs, not a general keyboard
// mapping.
type KeyCode int

const (
	KeyUp KeyCode = iota
	KeyDown
	KeyLeft
	KeyRight
	KeyEnter
	KeyEscape
	KeyTab
	KeySpace
	KeyW
	KeyA
	KeyS
	KeyD

	// Function keys - the immediate driver for this block: MangoHud's
	// frametime-log toggle is the keybind Shift_R+F12 (see step.go's chord
	// syntax), and games/benchmarks lean on F-keys generally.
	KeyF1
	KeyF2
	KeyF3
	KeyF4
	KeyF5
	KeyF6
	KeyF7
	KeyF8
	KeyF9
	KeyF10
	KeyF11
	KeyF12

	// Modifiers. Left/right are distinct constants, not one "Shift" the
	// caller can't disambiguate - a chord needs to name exactly which
	// physical key to hold, and MangoHud's toggle specifically wants the
	// RIGHT shift, not either one.
	KeyShiftL
	KeyShiftR
	KeyCtrlL
	KeyCtrlR
	KeyAltL
	KeyAltR
	KeyMetaL
	KeyMetaR

	// Number row.
	Key0
	Key1
	Key2
	Key3
	Key4
	Key5
	Key6
	Key7
	Key8
	Key9

	// The rest of the alphabet - W/A/S/D are already defined above.
	KeyB
	KeyC
	KeyE
	KeyF
	KeyG
	KeyH
	KeyI
	KeyJ
	KeyK
	KeyL
	KeyM
	KeyN
	KeyO
	KeyP
	KeyQ
	KeyR
	KeyT
	KeyU
	KeyV
	KeyX
	KeyY
	KeyZ
)

func (k KeyCode) String() string {
	switch k {
	case KeyUp:
		return "Up"
	case KeyDown:
		return "Down"
	case KeyLeft:
		return "Left"
	case KeyRight:
		return "Right"
	case KeyEnter:
		return "Enter"
	case KeyEscape:
		return "Escape"
	case KeyTab:
		return "Tab"
	case KeySpace:
		return "Space"
	case KeyW:
		return "W"
	case KeyA:
		return "A"
	case KeyS:
		return "S"
	case KeyD:
		return "D"
	case KeyF1:
		return "F1"
	case KeyF2:
		return "F2"
	case KeyF3:
		return "F3"
	case KeyF4:
		return "F4"
	case KeyF5:
		return "F5"
	case KeyF6:
		return "F6"
	case KeyF7:
		return "F7"
	case KeyF8:
		return "F8"
	case KeyF9:
		return "F9"
	case KeyF10:
		return "F10"
	case KeyF11:
		return "F11"
	case KeyF12:
		return "F12"
	case KeyShiftL:
		return "ShiftL"
	case KeyShiftR:
		return "ShiftR"
	case KeyCtrlL:
		return "CtrlL"
	case KeyCtrlR:
		return "CtrlR"
	case KeyAltL:
		return "AltL"
	case KeyAltR:
		return "AltR"
	case KeyMetaL:
		return "MetaL"
	case KeyMetaR:
		return "MetaR"
	case Key0:
		return "0"
	case Key1:
		return "1"
	case Key2:
		return "2"
	case Key3:
		return "3"
	case Key4:
		return "4"
	case Key5:
		return "5"
	case Key6:
		return "6"
	case Key7:
		return "7"
	case Key8:
		return "8"
	case Key9:
		return "9"
	case KeyB:
		return "B"
	case KeyC:
		return "C"
	case KeyE:
		return "E"
	case KeyF:
		return "F"
	case KeyG:
		return "G"
	case KeyH:
		return "H"
	case KeyI:
		return "I"
	case KeyJ:
		return "J"
	case KeyK:
		return "K"
	case KeyL:
		return "L"
	case KeyM:
		return "M"
	case KeyN:
		return "N"
	case KeyO:
		return "O"
	case KeyP:
		return "P"
	case KeyQ:
		return "Q"
	case KeyR:
		return "R"
	case KeyT:
		return "T"
	case KeyU:
		return "U"
	case KeyV:
		return "V"
	case KeyX:
		return "X"
	case KeyY:
		return "Y"
	case KeyZ:
		return "Z"
	default:
		return fmt.Sprintf("KeyCode(%d)", int(k))
	}
}

// Button identifies a gamepad button. Named after the Xbox-layout face
// button letters, which is what the Linux kernel's own evdev codes
// (BTN_SOUTH/BTN_A, BTN_EAST/BTN_B, ...) are aliased to - see codes.go.
//
// ButtonTriggerLeft/ButtonTriggerRight are the odd ones out: a real Xbox-
// layout pad's LT/RT are analog axes (ABS_Z/ABS_RZ), not EV_KEY buttons, but
// this package still models them as a Button because every other trigger
// user in this codebase - step.go's `btn:lt`/`btn:rt` tokens, a route
// wanting an atomic "pull the trigger" action - wants press+release
// ergonomics, not "move an axis and hold it" the way Axis's sticks work.
// The backend reconciles this by emitting BOTH the digital BTN_TL2/BTN_TR2
// AND the analog ABS_Z/ABS_RZ in the same event frame on press (see
// backend_uinput_linux.go's Button) - some games read one, some the other,
// and neither this package nor a route author knows which a given title
// wants, so both go out together.
type Button int

const (
	ButtonA Button = iota
	ButtonB
	ButtonX
	ButtonY
	ButtonDPadUp
	ButtonDPadDown
	ButtonDPadLeft
	ButtonDPadRight
	ButtonStart
	ButtonSelect
	ButtonShoulderLeft
	ButtonShoulderRight
	// ButtonTriggerLeft/ButtonTriggerRight are LT/RT - see the type's doc
	// comment above for why a trigger is modeled as a Button rather than an
	// Axis, and what the backend does about the analog/digital split.
	ButtonTriggerLeft
	ButtonTriggerRight
)

func (b Button) String() string {
	switch b {
	case ButtonA:
		return "A"
	case ButtonB:
		return "B"
	case ButtonX:
		return "X"
	case ButtonY:
		return "Y"
	case ButtonDPadUp:
		return "DPadUp"
	case ButtonDPadDown:
		return "DPadDown"
	case ButtonDPadLeft:
		return "DPadLeft"
	case ButtonDPadRight:
		return "DPadRight"
	case ButtonStart:
		return "Start"
	case ButtonSelect:
		return "Select"
	case ButtonShoulderLeft:
		return "ShoulderLeft"
	case ButtonShoulderRight:
		return "ShoulderRight"
	case ButtonTriggerLeft:
		return "TriggerLeft"
	case ButtonTriggerRight:
		return "TriggerRight"
	default:
		return fmt.Sprintf("Button(%d)", int(b))
	}
}

// Axis identifies a gamepad analog stick axis. Value range is -1.0..1.0;
// both Backend implementations clamp out-of-range input rather than emit
// nonsense - see ClampAxis.
type Axis int

const (
	AxisLeftX Axis = iota
	AxisLeftY
	AxisRightX
	AxisRightY
)

func (a Axis) String() string {
	switch a {
	case AxisLeftX:
		return "LeftX"
	case AxisLeftY:
		return "LeftY"
	case AxisRightX:
		return "RightX"
	case AxisRightY:
		return "RightY"
	default:
		return fmt.Sprintf("Axis(%d)", int(a))
	}
}

// MouseButton identifies a pointer button for the absolute mouse device (see
// PointerAbsRange). MouseRight is defined for completeness but is not yet
// wired to an evdev code - see mouseButtonEvdevCodes' doc comment in
// codes.go for why.
type MouseButton int

const (
	MouseLeft MouseButton = iota
	MouseRight
)

func (m MouseButton) String() string {
	switch m {
	case MouseLeft:
		return "Left"
	case MouseRight:
		return "Right"
	default:
		return fmt.Sprintf("MouseButton(%d)", int(m))
	}
}

// PointerAbsRange is the inclusive max of the absolute pointer device's
// ABS_X/ABS_Y range (min 0). A caller maps a screen pixel px on a W-wide
// screen to px*PointerAbsRange/W - this package stays screen-size-agnostic
// and never learns the real screen dimensions.
const PointerAbsRange = 32767

// ClampAbs restricts an absolute pointer coordinate to [0, PointerAbsRange] -
// the same reasoning as ClampAxis below: a Backend's wire format is a
// bounded integer, so an out-of-range coordinate (a scripting bug, or a
// caller that mis-scaled a pixel) must not silently reach it unclamped.
func ClampAbs(v int) int {
	switch {
	case v < 0:
		return 0
	case v > PointerAbsRange:
		return PointerAbsRange
	default:
		return v
	}
}

// ClampAxis restricts an axis value to the -1.0..1.0 range a real analog
// stick can produce. A route generating a value outside that range (a
// scripting bug, or a formula that overshoots) must not silently reach a
// Backend and emit whatever raw number it produced - Uinput's underlying
// wire format is a bounded integer, so an unclamped extreme would either
// overflow or send a value the game's input layer never expects from a real
// controller.
func ClampAxis(v float64) float64 {
	switch {
	case v > 1:
		return 1
	case v < -1:
		return -1
	default:
		return v
	}
}

// Backend drives synthetic keyboard and gamepad input. Every method that
// sends input blocks for holdMs before releasing (Key, Button) or before
// returning the stick to neutral (Axis) - see each implementation for the
// exact shape. A route is written once against this interface and works
// unattended (Uinput) or replayed by a human (Manual) without changes.
type Backend interface {
	// Name identifies the backend for logging (e.g. "uinput", "manual").
	Name() string
	// Key presses and releases a keyboard key, holding it for holdMs
	// milliseconds in between.
	Key(code KeyCode, holdMs int) error
	// KeyDown presses a keyboard key and returns immediately, without
	// releasing it. This is the low-level primitive Key's atomic
	// press+release cannot express: a chord (step.go's "chord:" step)
	// composes KeyDown/KeyUp calls to hold one key (e.g. Shift_R) while
	// tapping another (e.g. F12) - MangoHud's logging-toggle keybind, and
	// the reason this pair exists. A route that only ever needs an atomic
	// press+release should keep using Key.
	KeyDown(code KeyCode) error
	// KeyUp releases a keyboard key previously pressed with KeyDown. Calling
	// it for a key that was never pressed down is not an error - it mirrors
	// a real keyboard, where releasing a key that isn't held simply does
	// nothing.
	KeyUp(code KeyCode) error
	// Button presses and releases a gamepad button, holding it for holdMs
	// milliseconds in between.
	Button(b Button, holdMs int) error
	// Axis moves a gamepad stick axis to value (clamped to -1.0..1.0),
	// holds it for holdMs milliseconds, then returns it to neutral (0).
	Axis(a Axis, value float64, holdMs int) error
	// MouseMoveAbs moves the absolute pointer to (x,y), each in
	// [0, PointerAbsRange] (clamped). The device maps its range to the
	// whole screen, so (0,0) is the top-left corner and
	// (PointerAbsRange,PointerAbsRange) the bottom-right.
	MouseMoveAbs(x, y int) error
	// MouseClick presses and releases a pointer button, holding it for
	// holdMs milliseconds in between.
	MouseClick(b MouseButton, holdMs int) error
	// MouseMoveRel moves a separate, RELATIVE mouse device by (dx,dy)
	// pixels this frame (positive dx = right, positive dy = down). This is
	// a distinct device from the one MouseMoveAbs/MouseClick drive - see
	// MouseDeviceName's doc comment in wire.go - because a fullscreen
	// game reading RAW/RELATIVE mouse motion for its own menu cursor (e.g.
	// Hogwarts Legacy) never reacts to the absolute pointer's events at
	// all. Unlike MouseMoveAbs there is no range to clamp - a relative
	// device only ever reports "moved this much since last time", exactly
	// like a real mouse, so any int delta is valid.
	MouseMoveRel(dx, dy int) error
	// MouseClickRel presses and releases a button on the relative mouse
	// device (see MouseMoveRel), holding it for holdMs milliseconds in
	// between. This is a normal button click - unlike MouseClick there is
	// no touch-contact envelope to wrap it in, because the relative mouse
	// device is not INPUT_PROP_DIRECT and so is never treated as a
	// touchscreen.
	MouseClickRel(b MouseButton, holdMs int) error
	// Wait pauses for ms milliseconds - e.g. to let a menu animate in
	// before the next input.
	Wait(ms int) error
	// Close releases any resources the backend holds. For Uinput this
	// destroys the virtual device; a leaked one persists until process
	// exit and confuses the next run.
	Close() error
}
