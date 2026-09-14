//go:build linux

// This file is the Linux backend: it talks to /dev/uinput, a kernel-level
// virtual input device. That's why it works under gamescope and Wayland
// where X11 tools (xdotool and friends) do not - uinput events are
// synthesised inside the kernel's input core, below the display server
// entirely, so nothing about the compositor or session type matters to it.
//
// golang.org/x/sys/unix has no uinput-specific helpers (no UI_* ioctl
// numbers, no uinput_user_dev/input_event struct definitions - confirmed by
// grepping the vendored module source), so this file implements the wire
// protocol directly: raw ioctl request numbers derived from
// linux/uinput.h's _IOW/_IO macros (below), and hand-serialised copies of
// uinput_user_dev/input_event written as plain bytes (wire.go)
// rather than cast through an unsafe.Pointer, so there is no dependency on
// Go's struct layout/padding rules matching the kernel's. Every numeric
// constant here was cross-checked against a real copy of the kernel
// headers (see codes.go's doc comment), not recalled.
//
// This backend creates TWO virtual devices, not one. An earlier version
// created a single device mixing EV_KEY keyboard codes with gamepad buttons
// and ABS_X/ABS_Y axes, on the theory that one device is simpler than two.
// It was wrong: a real gamescope journal on a Steam Machine showed
// libinput refusing every event from it -
//
//	wlserver: [libinput] libinput bug: Event for missing capability
//	CAP_POINTER on device "rigbench-virtual-pad"
//
// libinput classifies a device from the capability bits it advertises. A
// device with EV_ABS axes but no proper gamepad identity (no BTN_GAMEPAD-
// family buttons registered ahead of the abs bits, or a shape libinput
// otherwise doesn't recognise as a joystick) gets read as pointer-like -
// and then rejected outright because it never declared CAP_POINTER
// (there's no EV_KEY BTN_LEFT/etc, no relative or absolute pointer axes in
// the pointer sense). Worth writing down so this isn't re-litigated:
// libinput deliberately does not handle joysticks/gamepads at all (that's
// a documented libinput design choice, not a bug to work around) - real
// gamepad input reaches games through SDL or Steam Input reading evdev
// directly, bypassing the compositor's libinput path entirely. So a
// virtual gamepad only ever needs to look like a gamepad to SDL, and must
// NOT look like anything libinput tries to interpret as a pointer.
//
// The fix is independent devices, created and destroyed together:
//   - a keyboard device (EV_KEY, keyboard keycodes only - no ABS_*, no
//     gamepad buttons) that libinput classifies as a keyboard, full stop.
//   - a gamepad device (BTN_GAMEPAD-family buttons + ABS_X/Y/RX/RY, each
//     with a declared absinfo range, plus a non-zero vendor/product id)
//     that SDL and Steam Input recognise as a game controller. libinput
//     still sees this device (it sees every evdev device gamescope's
//     wlserver enumerates), but with no pointer-shaped capability mix to
//     misclassify, it has nothing to reject.
//
// A third device was added later (setupPointer): an absolute pointer
// (EV_ABS ABS_X/ABS_Y + EV_KEY BTN_LEFT, INPUT_PROP_DIRECT) for clicking
// desktop GUIs under kwin-wayland, where xdotool/XTEST cannot reach the real
// Wayland pointer. This one is deliberately built to BE the thing libinput
// looks for above - it declares BTN_LEFT (CAP_POINTER) on purpose, so
// libinput accepts and routes it as a real pointer, the same event path a
// physical mouse or touchscreen would use.
//
// A fourth device was added later still (setupRelMouse): a RELATIVE mouse
// (EV_REL REL_X/REL_Y + EV_KEY BTN_LEFT/BTN_RIGHT, no INPUT_PROP, no ABS_*
// axes) because the pointer device above is INPUT_PROP_DIRECT - libinput
// treats it as a touchscreen - and a fullscreen game reading RAW/RELATIVE
// mouse motion for its own menu cursor (e.g. Hogwarts Legacy) never reacts
// to a touchscreen's events at all; it only reads REL_X/REL_Y deltas from a
// device shaped like an ordinary mouse. The pointer device stays for
// clicking desktop GUIs; this one exists purely so a game's own cursor
// moves under a route driving it unattended.
package input

import (
	"errors"
	"fmt"
	"os"
	"time"

	"golang.org/x/sys/unix"
)

const uinputPath = "/dev/uinput"

// deviceSettleDelay is the pause after UI_DEV_CREATE and before the first
// event is written. This looks removable - the ioctl already returned
// successfully - and it is not: UI_DEV_CREATE only asks the kernel to start
// publishing the device, it does not block until every consumer has
// enumerated it. The compositor and the game both discover a new evdev
// device asynchronously (via udev/inotify), and an event written in that
// window is silently dropped - there is no error, the write just never
// reaches anything. This delay is the difference between a route that
// occasionally, unreproducibly fails to press its first key and one that
// doesn't.
const deviceSettleDelay = 250 * time.Millisecond

// Raw ioctl request numbers from linux/uinput.h. Linux's ioctl encoding is
// _IOC(dir, type, nr, size) = dir<<30 | size<<16 | type<<8 | nr, with
// type='U' (0x55) for every UI_* request below. UI_SET_EVBIT/KEYBIT/ABSBIT
// are _IOW(UINPUT_IOCTL_BASE, nr, int) - direction=write(1), size=sizeof(int)=4
// - which is why they all share the 0x40045500 base (dir<<30 | size<<16 |
// type<<8 = 0x40000000 | 0x00040000 | 0x00005500) plus their own nr.
// UI_DEV_CREATE/DESTROY are _IO (no data), so they're just type<<8 | nr.
const (
	uiSetEvBit   = 0x40045564 // _IOW('U', 100, int)
	uiSetKeyBit  = 0x40045565 // _IOW('U', 101, int)
	uiSetAbsBit  = 0x40045567 // _IOW('U', 103, int)
	uiDevCreate  = 0x5501     // _IO('U', 1)
	uiDevDestroy = 0x5502     // _IO('U', 2)

	// uiSetPropBit is UI_SET_PROPBIT, _IOW(UINPUT_IOCTL_BASE, 110, int) -
	// same encoding family as the UI_SET_*BIT constants above:
	// 0x40045500 | 110(=0x6e) = 0x4004556e. It is what registers
	// inputPropDirect below on the pointer device.
	uiSetPropBit = 0x4004556e

	// uiSetRelBit is UI_SET_RELBIT, _IOW('U', 102, int) - same encoding
	// family as the UI_SET_*BIT constants above, sitting between
	// uiSetKeyBit (101, 0x...565) and uiSetAbsBit (103, 0x...567):
	// 0x40045500 | 102(=0x66) = 0x40045566. It is what registers relX/relY
	// below on the relative mouse device (setupRelMouse) - the EV_REL
	// counterpart of uiSetAbsBit for EV_ABS axes.
	uiSetRelBit = 0x40045566
)

// inputPropDirect is INPUT_PROP_DIRECT from linux/input-event-codes.h - set
// via uiSetPropBit on the pointer device only. It tells the input layer this
// device's absolute coordinates map directly onto the whole display (like a
// touchscreen), rather than being a relative/indirect pointer - the property
// that makes libinput and the compositor treat (x,y) as "this point on
// screen" instead of "move the existing cursor by this delta".
const inputPropDirect = 0x01

// pointerAbsRange is the pointer device's declared ABS_X/ABS_Y max (min 0) -
// an unexported alias for input.go's exported PointerAbsRange, so setupPointer
// below reads as this file's own wire-level concern rather than a reference
// to the public API constant callers use.
const pointerAbsRange = PointerAbsRange

// axisRange is the +/- bound reported for every ABS_* axis this backend
// exposes (a typical joystick range; matches what evtest shows for a real
// Xbox-layout pad). Axis() scales its -1.0..1.0 input into this range.
const axisRange = 32767

// axisFuzz and axisFlat are the fuzz/flat fields of each declared axis's
// absinfo (see uinputDeviceSpec/buildUserDev in wire.go). flat in
// particular is what SDL and games read as the stick's dead zone; an axis
// declared with a range but flat=0 has no dead zone at all, so electrical
// noise at rest would read as the stick constantly drifting off-center.
// Both values are small relative to axisRange - a real Xbox-layout pad's
// own reported flat is in a comparable ballpark - and exist to make the
// axis look like a plausible real stick, not to shape gameplay.
const (
	axisFuzz = 16
	axisFlat = 128
)

// triggerRange is the declared max (min 0) for the trigger axes ABS_Z/
// ABS_RZ - LT/RT rest at 0 and go to a positive "full pull" value, unlike
// the sticks' signed, centered [-axisRange, axisRange]. 255 mirrors what a
// real Xbox-layout pad reports for its own trigger range (an 8-bit
// potentiometer reading) rather than reusing axisRange, which would imply a
// trigger has as much travel resolution as a stick and, worse, a negative
// half that a real trigger can never report.
const triggerRange = 255

var _ Backend = (*Uinput)(nil)

// Uinput drives four independent virtual devices - a keyboard, a gamepad,
// an absolute pointer, and a relative mouse - created and torn down
// together. See this file's package doc for why they must be separate
// devices rather than one combined device.
type Uinput struct {
	kb    *os.File // keyboard: EV_KEY keyboard codes only
	gp    *os.File // gamepad: EV_KEY gamepad buttons + EV_ABS axes
	ptr   *os.File // pointer: EV_KEY BTN_LEFT + EV_ABS ABS_X/ABS_Y, INPUT_PROP_DIRECT
	mouse *os.File // relative mouse: EV_REL REL_X/REL_Y + EV_KEY BTN_LEFT/BTN_RIGHT, NO INPUT_PROP (a normal mouse games read as raw/relative motion)

	// ptrX/ptrY are the pointer's last absolute position (set by MouseMoveAbs).
	// MouseClick re-asserts them in the SAME event frame as BTN_TOUCH: a
	// touchscreen (which INPUT_PROP_DIRECT makes this) registers a tap only when
	// the contact carries a position, so a BTN_TOUCH without ABS_X/ABS_Y in the
	// frame moves nothing and clicks nothing.
	ptrX, ptrY int32
}

// NewUinput opens /dev/uinput four times (uinput supports multiple
// independent opens, each producing its own device on UI_DEV_CREATE),
// registers the keyboard codes, gamepad buttons/axes, pointer button/axes,
// and relative-mouse button/axes on one each, and creates all four virtual
// devices. The caller must call Close when done - a leaked uinput device
// persists until process exit.
func NewUinput() (*Uinput, error) {
	kb, err := os.OpenFile(uinputPath, os.O_WRONLY|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, fmt.Errorf("input: open %s (keyboard): %w", uinputPath, err)
	}
	if err := setupKeyboard(kb); err != nil {
		kb.Close()
		return nil, err
	}

	gp, err := os.OpenFile(uinputPath, os.O_WRONLY|unix.O_NONBLOCK, 0)
	if err != nil {
		// The keyboard device already exists at this point - destroy it
		// rather than leaving a half-created set (one live device, others
		// never attempted) for the next run to trip over.
		destroyAndClose(kb)
		return nil, fmt.Errorf("input: open %s (gamepad): %w", uinputPath, err)
	}
	if err := setupGamepad(gp); err != nil {
		destroyAndClose(kb)
		gp.Close()
		return nil, err
	}

	ptr, err := os.OpenFile(uinputPath, os.O_WRONLY|unix.O_NONBLOCK, 0)
	if err != nil {
		// Both the keyboard and gamepad devices already exist - destroy
		// both rather than leaving a half-created set behind.
		destroyAndClose(kb)
		destroyAndClose(gp)
		return nil, fmt.Errorf("input: open %s (pointer): %w", uinputPath, err)
	}
	if err := setupPointer(ptr); err != nil {
		destroyAndClose(kb)
		destroyAndClose(gp)
		ptr.Close()
		return nil, err
	}

	mouse, err := os.OpenFile(uinputPath, os.O_WRONLY|unix.O_NONBLOCK, 0)
	if err != nil {
		// The keyboard, gamepad, and pointer devices already exist - destroy
		// all three rather than leaving a half-created set behind.
		destroyAndClose(kb)
		destroyAndClose(gp)
		destroyAndClose(ptr)
		return nil, fmt.Errorf("input: open %s (mouse): %w", uinputPath, err)
	}
	if err := setupRelMouse(mouse); err != nil {
		destroyAndClose(kb)
		destroyAndClose(gp)
		destroyAndClose(ptr)
		mouse.Close()
		return nil, err
	}

	u := &Uinput{kb: kb, gp: gp, ptr: ptr, mouse: mouse}

	// See deviceSettleDelay's doc comment - do not remove this. All four
	// devices were just created; one shared wait after the last
	// UI_DEV_CREATE covers all of them (the earlier devices have only had
	// more time to settle by the time this runs, never less).
	time.Sleep(deviceSettleDelay)
	return u, nil
}

// setupKeyboard registers every KeyCode this package knows about and
// creates the keyboard device. EV_ABS is never enabled and no button code
// is registered - this device is keyboard keys and nothing else, which is
// what makes libinput classify it as a keyboard rather than trying (and
// failing) to decide what else it might be.
func setupKeyboard(f *os.File) error {
	fd := int(f.Fd())

	if err := unix.IoctlSetInt(fd, uiSetEvBit, unix.EV_KEY); err != nil {
		return fmt.Errorf("input: keyboard UI_SET_EVBIT EV_KEY: %w", err)
	}
	for _, code := range keyEvdevCodes {
		if err := unix.IoctlSetInt(fd, uiSetKeyBit, int(code)); err != nil {
			return fmt.Errorf("input: keyboard UI_SET_KEYBIT %d: %w", code, err)
		}
	}

	spec := uinputDeviceSpec{name: KeyboardDeviceName, productID: keyboardProductID}
	if _, err := f.Write(buildUserDev(spec)); err != nil {
		return fmt.Errorf("input: write keyboard uinput_user_dev: %w", err)
	}
	if _, err := unix.IoctlRetInt(fd, uiDevCreate); err != nil {
		return fmt.Errorf("input: keyboard UI_DEV_CREATE: %w", err)
	}
	return nil
}

// setupGamepad registers every Button and Axis this package knows about
// and creates the gamepad device. btnSouth (codes.go) is registered as
// part of buttonEvdevCodes below, and btnSouth IS BTN_GAMEPAD - they are
// the same numeric evdev code (0x130), not merely related ones - so this
// loop already sets the BTN_GAMEPAD bit that marks the device as a gamepad
// by convention; no separate registration is needed or possible.
//
// buttonEvdevCodes already carries btnTL2/btnTR2 (the triggers' DIGITAL
// code - see ButtonTriggerLeft/Right in codes.go), so the UI_SET_KEYBIT loop
// below registers them for free; no separate keybit call is needed. The
// triggers' ANALOG side (ABS_Z/ABS_RZ) is a second, independently-ranged
// axis group - registered via triggerAxisEvdevCodes below and given its own
// unsigned [0, triggerRange] absinfo (see uinputDeviceSpec's doc comment in
// wire.go), separate from the sticks' signed, dead-zoned absAxes.
func setupGamepad(f *os.File) error {
	fd := int(f.Fd())

	if err := unix.IoctlSetInt(fd, uiSetEvBit, unix.EV_KEY); err != nil {
		return fmt.Errorf("input: gamepad UI_SET_EVBIT EV_KEY: %w", err)
	}
	if err := unix.IoctlSetInt(fd, uiSetEvBit, unix.EV_ABS); err != nil {
		return fmt.Errorf("input: gamepad UI_SET_EVBIT EV_ABS: %w", err)
	}

	for _, code := range buttonEvdevCodes {
		if err := unix.IoctlSetInt(fd, uiSetKeyBit, int(code)); err != nil {
			return fmt.Errorf("input: gamepad UI_SET_KEYBIT %d: %w", code, err)
		}
	}
	absAxes := make([]uint16, 0, len(axisEvdevCodes))
	for _, code := range axisEvdevCodes {
		if err := unix.IoctlSetInt(fd, uiSetAbsBit, int(code)); err != nil {
			return fmt.Errorf("input: gamepad UI_SET_ABSBIT %d: %w", code, err)
		}
		absAxes = append(absAxes, code)
	}
	triggerAxes := make([]uint16, 0, len(triggerAxisEvdevCodes))
	for _, code := range triggerAxisEvdevCodes {
		if err := unix.IoctlSetInt(fd, uiSetAbsBit, int(code)); err != nil {
			return fmt.Errorf("input: gamepad UI_SET_ABSBIT %d: %w", code, err)
		}
		triggerAxes = append(triggerAxes, code)
	}

	spec := uinputDeviceSpec{
		name:        GamepadDeviceName,
		productID:   gamepadProductID,
		absAxes:     absAxes,
		absMin:      -axisRange,
		absMax:      axisRange,
		absFuzz:     axisFuzz,
		absFlat:     axisFlat,
		triggerAxes: triggerAxes,
		triggerMin:  0,
		triggerMax:  triggerRange,
		triggerFuzz: 0,
		triggerFlat: 0,
	}
	if _, err := f.Write(buildUserDev(spec)); err != nil {
		return fmt.Errorf("input: write gamepad uinput_user_dev: %w", err)
	}
	if _, err := unix.IoctlRetInt(fd, uiDevCreate); err != nil {
		return fmt.Errorf("input: gamepad UI_DEV_CREATE: %w", err)
	}
	return nil
}

// setupPointer registers BTN_LEFT (the CAP_POINTER capability - see
// btnLeft's doc comment in codes.go) and the ABS_X/ABS_Y axes, marks the
// device INPUT_PROP_DIRECT (its absolute range maps onto the whole screen,
// like a touchscreen, rather than acting as a relative-motion mouse), and
// creates the pointer device. Its abs range is [0, pointerAbsRange] with
// zero fuzz/flat - deliberately different from the gamepad's signed,
// dead-zoned range (see uinputDeviceSpec's doc comment in wire.go): a
// pointer has no rest position to fuzz around.
func setupPointer(f *os.File) error {
	fd := int(f.Fd())

	if err := unix.IoctlSetInt(fd, uiSetEvBit, unix.EV_KEY); err != nil {
		return fmt.Errorf("input: pointer UI_SET_EVBIT EV_KEY: %w", err)
	}
	for _, code := range []int{btnLeft, btnRight, btnTouch} {
		if err := unix.IoctlSetInt(fd, uiSetKeyBit, code); err != nil {
			return fmt.Errorf("input: pointer UI_SET_KEYBIT %d: %w", code, err)
		}
	}

	if err := unix.IoctlSetInt(fd, uiSetEvBit, unix.EV_ABS); err != nil {
		return fmt.Errorf("input: pointer UI_SET_EVBIT EV_ABS: %w", err)
	}
	for _, code := range []uint16{absX, absY} {
		if err := unix.IoctlSetInt(fd, uiSetAbsBit, int(code)); err != nil {
			return fmt.Errorf("input: pointer UI_SET_ABSBIT %d: %w", code, err)
		}
	}

	if err := unix.IoctlSetInt(fd, uiSetPropBit, inputPropDirect); err != nil {
		return fmt.Errorf("input: pointer UI_SET_PROPBIT INPUT_PROP_DIRECT: %w", err)
	}

	spec := uinputDeviceSpec{
		name:      PointerDeviceName,
		productID: pointerProductID,
		absAxes:   []uint16{absX, absY},
		absMin:    0,
		absMax:    pointerAbsRange,
		absFuzz:   0,
		absFlat:   0,
	}
	if _, err := f.Write(buildUserDev(spec)); err != nil {
		return fmt.Errorf("input: write pointer uinput_user_dev: %w", err)
	}
	if _, err := unix.IoctlRetInt(fd, uiDevCreate); err != nil {
		return fmt.Errorf("input: pointer UI_DEV_CREATE: %w", err)
	}
	return nil
}

// setupRelMouse registers BTN_LEFT/BTN_RIGHT (EV_KEY, the same button codes
// setupPointer uses - see btnLeft/btnRight in codes.go) and REL_X/REL_Y
// (EV_REL, via relX/relY), and creates the mouse device. Unlike setupPointer
// this device:
//   - does NOT register btnTouch - there is no touch envelope on a relative
//     mouse; a real USB mouse never sends BTN_TOUCH either.
//   - does NOT enable EV_ABS or declare any ABS_* axis - a relative mouse
//     has no absolute position to report.
//   - does NOT set INPUT_PROP_DIRECT - that property is what makes the
//     pointer device (setupPointer) look like a touchscreen to libinput;
//     leaving it unset here is what makes this device look like an
//     ordinary mouse instead, generating REL_X/REL_Y motion deltas rather
//     than an absolute position. That is the whole reason this device
//     exists: a fullscreen game reading RAW/RELATIVE mouse motion for its
//     menu cursor (e.g. Hogwarts Legacy) never reacts to the absolute
//     pointer device, only to a device shaped like this one.
func setupRelMouse(f *os.File) error {
	fd := int(f.Fd())

	if err := unix.IoctlSetInt(fd, uiSetEvBit, unix.EV_KEY); err != nil {
		return fmt.Errorf("input: mouse UI_SET_EVBIT EV_KEY: %w", err)
	}
	for _, code := range []int{btnLeft, btnRight} {
		if err := unix.IoctlSetInt(fd, uiSetKeyBit, code); err != nil {
			return fmt.Errorf("input: mouse UI_SET_KEYBIT %d: %w", code, err)
		}
	}

	if err := unix.IoctlSetInt(fd, uiSetEvBit, unix.EV_REL); err != nil {
		return fmt.Errorf("input: mouse UI_SET_EVBIT EV_REL: %w", err)
	}
	for _, code := range []int{relX, relY} {
		if err := unix.IoctlSetInt(fd, uiSetRelBit, code); err != nil {
			return fmt.Errorf("input: mouse UI_SET_RELBIT %d: %w", code, err)
		}
	}

	// No absAxes - unlike setupKeyboard's spec (also axis-free), this isn't
	// merely "nothing to declare yet", it's load-bearing: declaring any
	// ABS_* axis here would make this device look like the touchscreen this
	// feature exists to avoid being.
	spec := uinputDeviceSpec{name: MouseDeviceName, productID: mouseProductID}
	if _, err := f.Write(buildUserDev(spec)); err != nil {
		return fmt.Errorf("input: write mouse uinput_user_dev: %w", err)
	}
	if _, err := unix.IoctlRetInt(fd, uiDevCreate); err != nil {
		return fmt.Errorf("input: mouse UI_DEV_CREATE: %w", err)
	}
	return nil
}

// destroyAndClose best-effort tears down a device this file itself just
// created, on a path where NewUinput is about to fail overall (e.g. the
// gamepad device could not be opened or set up after the keyboard device
// already exists). Errors are deliberately swallowed here: the function
// this runs inside is already returning a different, more specific error
// to the caller, and a failure to clean up a device that was only just
// created is secondary to that.
func destroyAndClose(f *os.File) {
	unix.IoctlRetInt(int(f.Fd()), uiDevDestroy) //nolint:errcheck
	f.Close()
}

func (u *Uinput) Name() string { return "uinput" }

func (u *Uinput) Key(code KeyCode, holdMs int) error {
	ev, ok := keyEvdevCodes[code]
	if !ok {
		return fmt.Errorf("input: unknown KeyCode %v", code)
	}
	return pressRelease(u.kb, unix.EV_KEY, ev, holdMs)
}

// Button presses and releases b, holding it for holdMs. For every ordinary
// button this is pressRelease's plain EV_KEY press+release. For
// ButtonTriggerLeft/ButtonTriggerRight it is more: see triggerPressRelease
// below.
func (u *Uinput) Button(b Button, holdMs int) error {
	ev, ok := buttonEvdevCodes[b]
	if !ok {
		return fmt.Errorf("input: unknown Button %v", b)
	}
	if axisEv, isTrigger := triggerAxisEvdevCodes[b]; isTrigger {
		return triggerPressRelease(u.gp, ev, axisEv, holdMs)
	}
	return pressRelease(u.gp, unix.EV_KEY, ev, holdMs)
}

// triggerPressRelease presses a trigger button (keyCode = btnTL2/btnTR2)
// AND drives its paired analog axis (axisCode = absZ/absRZ) to
// triggerRange, in the same event frame, holds for holdMs, then releases
// both to 0 in the same frame. This dual emission exists because a real
// trigger is fundamentally analog - some games read the digital BTN_TL2/
// BTN_TR2 "pulled past the click point" signal, others read only the
// analog ABS_Z/ABS_RZ value, and this package has no way to know which a
// given title (Cyberpunk 2077's Quick Preset/Resolution Scaling spinners,
// the feature this exists for) will read - so both go out together rather
// than guessing. It is pressRelease's shape (press, syn, hold, release,
// syn) with a second EV_ABS event added to each half.
func triggerPressRelease(f *os.File, keyCode, axisCode uint16, holdMs int) error {
	if err := emit(f, unix.EV_KEY, keyCode, 1); err != nil {
		return err
	}
	if err := emit(f, unix.EV_ABS, axisCode, triggerRange); err != nil {
		return err
	}
	if err := syn(f); err != nil {
		return err
	}
	time.Sleep(time.Duration(holdMs) * time.Millisecond)

	if err := emit(f, unix.EV_KEY, keyCode, 0); err != nil {
		return err
	}
	if err := emit(f, unix.EV_ABS, axisCode, 0); err != nil {
		return err
	}
	return syn(f)
}

// KeyDown presses code and returns immediately without releasing it - the
// primitive step.go's executeChord composes into "hold this, tap that,
// release in reverse" sequences. Unlike Key/pressRelease, there is no
// internal sleep here: the caller (executeChord) owns the hold duration
// between pressing every chord key down and releasing them, exactly the
// way it owns the order.
func (u *Uinput) KeyDown(code KeyCode) error {
	ev, ok := keyEvdevCodes[code]
	if !ok {
		return fmt.Errorf("input: unknown KeyCode %v", code)
	}
	if err := emit(u.kb, unix.EV_KEY, ev, 1); err != nil {
		return err
	}
	return syn(u.kb)
}

// KeyUp releases code, previously pressed with KeyDown.
func (u *Uinput) KeyUp(code KeyCode) error {
	ev, ok := keyEvdevCodes[code]
	if !ok {
		return fmt.Errorf("input: unknown KeyCode %v", code)
	}
	if err := emit(u.kb, unix.EV_KEY, ev, 0); err != nil {
		return err
	}
	return syn(u.kb)
}

func (u *Uinput) Axis(a Axis, value float64, holdMs int) error {
	ev, ok := axisEvdevCodes[a]
	if !ok {
		return fmt.Errorf("input: unknown Axis %v", a)
	}
	value = ClampAxis(value)
	scaled := int32(value * axisRange)

	if err := emit(u.gp, unix.EV_ABS, ev, scaled); err != nil {
		return err
	}
	if err := syn(u.gp); err != nil {
		return err
	}
	time.Sleep(time.Duration(holdMs) * time.Millisecond)

	// Return the stick to neutral - a route should never leave a stick
	// deflected after the call that moved it returns.
	if err := emit(u.gp, unix.EV_ABS, ev, 0); err != nil {
		return err
	}
	return syn(u.gp)
}

// MouseMoveAbs moves the absolute pointer to (x,y), each clamped to
// [0, pointerAbsRange] via ClampAbs. Unlike Axis, there is no return-to-
// neutral afterwards - an absolute pointer position has no neutral to
// return to; the point IS the state, exactly like a real mouse cursor
// staying wherever it was last moved.
func (u *Uinput) MouseMoveAbs(x, y int) error {
	x = ClampAbs(x)
	y = ClampAbs(y)
	u.ptrX, u.ptrY = int32(x), int32(y)

	if err := emit(u.ptr, unix.EV_ABS, absX, int32(x)); err != nil {
		return err
	}
	if err := emit(u.ptr, unix.EV_ABS, absY, int32(y)); err != nil {
		return err
	}
	return syn(u.ptr)
}

// MouseClick presses and releases a pointer button at the pointer's current
// absolute position, holding it for holdMs milliseconds in between. Because the
// device is INPUT_PROP_DIRECT (a touchscreen to libinput), the press is wrapped
// in a BTN_TOUCH contact envelope - BTN_TOUCH down, then the button down, hold,
// button up, then BTN_TOUCH up - so libinput registers a tap/click at the
// current point rather than just moving the cursor (see btnTouch in codes.go).
func (u *Uinput) MouseClick(b MouseButton, holdMs int) error {
	ev, ok := mouseButtonEvdevCodes[b]
	if !ok {
		return fmt.Errorf("input: unknown MouseButton %v", b)
	}
	// Re-assert the absolute position IN THIS FRAME with BTN_TOUCH so libinput
	// registers a tap at the point (a touchscreen contact carries its position).
	if err := emit(u.ptr, unix.EV_ABS, absX, u.ptrX); err != nil {
		return err
	}
	if err := emit(u.ptr, unix.EV_ABS, absY, u.ptrY); err != nil {
		return err
	}
	if err := emit(u.ptr, unix.EV_KEY, btnTouch, 1); err != nil {
		return err
	}
	if err := emit(u.ptr, unix.EV_KEY, ev, 1); err != nil {
		return err
	}
	if err := syn(u.ptr); err != nil {
		return err
	}
	time.Sleep(time.Duration(holdMs) * time.Millisecond)
	if err := emit(u.ptr, unix.EV_KEY, ev, 0); err != nil {
		return err
	}
	if err := emit(u.ptr, unix.EV_KEY, btnTouch, 0); err != nil {
		return err
	}
	return syn(u.ptr)
}

// MouseMoveRel moves the relative mouse by (dx,dy) pixels this frame
// (positive dx = right, positive dy = down). Unlike MouseMoveAbs there is no
// stored position and nothing to clamp - a relative device has no range, it
// only ever reports "moved this much since last time", exactly like a real
// mouse. A zero axis is skipped rather than emitted as a REL event with
// value 0: a real mouse never reports "moved zero" on an axis it didn't
// move, and some input stacks treat an explicit zero-delta REL event as a
// (harmless but pointless) no-op event to process - so this only ever
// writes the axes that actually changed, then always syncs the frame.
func (u *Uinput) MouseMoveRel(dx, dy int) error {
	if dx != 0 {
		if err := emit(u.mouse, unix.EV_REL, relX, int32(dx)); err != nil {
			return err
		}
	}
	if dy != 0 {
		if err := emit(u.mouse, unix.EV_REL, relY, int32(dy)); err != nil {
			return err
		}
	}
	return syn(u.mouse)
}

// MouseClickRel presses and releases a button on the relative mouse device,
// holding it for holdMs milliseconds in between. Unlike MouseClick there is
// no BTN_TOUCH envelope and no position to re-assert - this device is not
// INPUT_PROP_DIRECT, so libinput and the game read it as an ordinary mouse
// button press, not a touchscreen tap that needs a contact point attached.
func (u *Uinput) MouseClickRel(b MouseButton, holdMs int) error {
	ev, ok := mouseButtonEvdevCodes[b]
	if !ok {
		return fmt.Errorf("input: unknown MouseButton %v", b)
	}
	return pressRelease(u.mouse, unix.EV_KEY, ev, holdMs)
}

func pressRelease(f *os.File, evType, code uint16, holdMs int) error {
	if err := emit(f, evType, code, 1); err != nil {
		return err
	}
	if err := syn(f); err != nil {
		return err
	}
	time.Sleep(time.Duration(holdMs) * time.Millisecond)

	if err := emit(f, evType, code, 0); err != nil {
		return err
	}
	return syn(f)
}

func (u *Uinput) Wait(ms int) error {
	time.Sleep(time.Duration(ms) * time.Millisecond)
	return nil
}

// Close destroys all four virtual devices and closes all four file
// descriptors, always attempting every step regardless of earlier failures.
// A uinput device that is never destroyed persists (visible in
// /proc/bus/input/devices) until the creating process exits, and a set
// where only some devices were torn down is worse than a plain leak: the
// next run on the same machine finds some stale devices present and others
// gone, which is a more confusing state to debug than "all still there".
func (u *Uinput) Close() error {
	kbDestroyErr := destroy(u.kb)
	kbCloseErr := u.kb.Close()
	gpDestroyErr := destroy(u.gp)
	gpCloseErr := u.gp.Close()
	ptrDestroyErr := destroy(u.ptr)
	ptrCloseErr := u.ptr.Close()
	mouseDestroyErr := destroy(u.mouse)
	mouseCloseErr := u.mouse.Close()

	return errors.Join(
		wrapErr("keyboard UI_DEV_DESTROY", kbDestroyErr),
		wrapErr("keyboard close", kbCloseErr),
		wrapErr("gamepad UI_DEV_DESTROY", gpDestroyErr),
		wrapErr("gamepad close", gpCloseErr),
		wrapErr("pointer UI_DEV_DESTROY", ptrDestroyErr),
		wrapErr("pointer close", ptrCloseErr),
		wrapErr("mouse UI_DEV_DESTROY", mouseDestroyErr),
		wrapErr("mouse close", mouseCloseErr),
	)
}

func destroy(f *os.File) error {
	_, err := unix.IoctlRetInt(int(f.Fd()), uiDevDestroy)
	return err
}

func wrapErr(what string, err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("input: %s: %w", what, err)
}

func emit(f *os.File, evType, code uint16, value int32) error {
	_, err := f.Write(buildEvent(evType, code, value))
	return err
}

func syn(f *os.File) error {
	_, err := f.Write(buildEvent(unix.EV_SYN, synReport, 0))
	return err
}
