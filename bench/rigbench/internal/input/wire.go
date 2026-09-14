package input

// This file has no build tag on purpose, the same reasoning as codes.go's:
// buildUserDev/buildEvent are pure byte-serialization logic (struct
// uinput_user_dev / struct input_event, transcribed field-by-field from
// linux/uinput.h and linux/input.h) with no dependency on actually running
// on Linux or touching /dev/uinput - "bytes" and "encoding/binary" are the
// only imports. Keeping it platform-independent means wire_test.go's checks
// on exactly which absinfo slot each declared axis lands in (the same class
// of "wrong code silently sends the wrong thing" mistake codes.go's tests
// guard against) run on every platform, including this project's own
// non-Linux dev machine, rather than being unreachable except on the one
// platform that can build backend_uinput_linux.go (the file that actually
// calls buildUserDev against a real /dev/uinput, and IS //go:build linux).

import (
	"bytes"
	"encoding/binary"
)

// busUSB is BUS_USB from linux/input.h - what the virtual device reports
// itself as when queried (e.g. by evtest). The specific vendor/product IDs
// below are arbitrary (0x0000 is reserved/invalid - and a known source of
// odd behaviour in SDL/udev's gamepad database lookups, which is exactly
// the kind of misclassification this file exists to avoid - so a
// distinguishable placeholder pair is used instead for each device).
const (
	busUSB   = 0x03
	vendorID = 0x1209 // pid.codes' shared open-source VID, used as a placeholder

	keyboardProductID = 0x0001
	// gamepadProductID was bumped 0x0002 -> 0x0012 when LT/RT trigger axes
	// (ABS_Z/ABS_RZ) were added: Steam Input caches a controller's button/axis
	// MAPPING keyed by VID/PID, so a pad that gains new axes under the SAME
	// VID/PID keeps its old, trigger-less cached mapping and the game never
	// sees the new axes (verified on the Steam Machine 2026-07-29 - dpad/face/
	// shoulder/stick all worked, but btn:lt/btn:rt reached uinput yet did
	// nothing in Cyberpunk's LT/RT menu spinners). A fresh product id makes
	// Steam Input re-detect the device and build a mapping that includes the
	// triggers. Bump this again if the device's capability shape ever changes
	// in a way Steam has already cached.
	gamepadProductID = 0x0012
	pointerProductID = 0x0003
	mouseProductID   = 0x0004
)

// KeyboardDeviceName and GamepadDeviceName are the names the two virtual
// devices register under - what shows up as the "N: Name=" line in
// /proc/bus/input/devices. Exported so a caller (cmd/rigbench's
// input-selftest) can look for these exact strings when confirming each
// device appeared, and disappeared, without hardcoding a second copy that
// could drift from this one.
//
// These are independent devices, not one combined device, because
// libinput classifies a device from the capabilities it advertises: a
// single device mixing EV_KEY keyboard codes with ABS_X/ABS_Y and no
// gamepad identity gets misread as pointer-like and rejected ("Event for
// missing capability CAP_POINTER" - the bug this split fixes). Splitting
// keyboard keys and gamepad buttons/axes onto separate devices, each
// advertising only the capabilities appropriate to what it claims to be,
// is what lets libinput (for the keyboard) and SDL/Steam Input (for the
// gamepad, which libinput deliberately never touches - see
// backend_uinput_linux.go's package doc) each classify it correctly.
//
// GamepadDeviceName keeps the pre-split name ("rigbench-virtual-pad") so
// it matches what already appears in existing gamescope journal output.
const (
	KeyboardDeviceName = "rigbench-virtual-keyboard"
	GamepadDeviceName  = "rigbench-virtual-pad"
)

// PointerDeviceName is the third virtual device's registered name - an
// absolute pointer (EV_ABS ABS_X/ABS_Y + EV_KEY BTN_LEFT, INPUT_PROP_DIRECT)
// kept independent of the keyboard and gamepad devices for the same
// libinput-classification reason documented above and in
// backend_uinput_linux.go's package doc: a device must advertise exactly
// the capability shape of the thing it claims to be.
const PointerDeviceName = "rigbench-virtual-pointer"

// MouseDeviceName is the fourth virtual device's registered name - a
// RELATIVE mouse (EV_REL REL_X/REL_Y + EV_KEY BTN_LEFT/BTN_RIGHT, NO
// INPUT_PROP_DIRECT and no ABS_* axes at all) kept independent of the other
// three for the same libinput-classification reason documented above: a
// device must advertise exactly the capability shape of the thing it
// claims to be. This one exists because PointerDeviceName's absolute
// device is INPUT_PROP_DIRECT - libinput treats it as a touchscreen - and a
// fullscreen game reading RAW/RELATIVE mouse motion for its menu cursor
// (e.g. Hogwarts Legacy) never sees events from a touchscreen device at
// all. MouseDeviceName is a plain relative mouse instead, the shape a game
// actually listens for.
const MouseDeviceName = "rigbench-virtual-mouse"

// absCount is ABS_CNT from linux/input-event-codes.h (ABS_MAX+1 = 0x40) -
// the fixed array size the kernel's uinput_user_dev struct expects for each
// of absmax/absmin/absfuzz/absflat, regardless of how many axes this
// backend actually uses.
const absCount = 64

// uinputDeviceSpec is the per-device inputs to buildUserDev: the four
// virtual devices this package creates share the wire format but differ in
// name, product id, and (keyboard aside) declared axis range(s). The
// gamepad's sticks and the pointer's ABS_X/ABS_Y need genuinely different
// absinfo: the gamepad is signed and centered ([-axisRange, axisRange] with
// a fuzz/flat dead zone, matching a real stick), the pointer is unsigned and
// dead-zone-free ([0, pointerAbsRange], fuzz 0, flat 0 - a pointer has no
// rest position to fuzz around). Both callers (setupGamepad/setupPointer in
// backend_uinput_linux.go) set these fields explicitly rather than relying
// on a default, since 0 is a valid min for the pointer but not for the
// gamepad.
//
// The gamepad additionally carries a SECOND, independent range via
// triggerAxes/triggerMin/triggerMax/triggerFuzz/triggerFlat: LT/RT (ABS_Z/
// ABS_RZ) rest at 0 and go to a positive max, the same unsigned/dead-zone-
// free shape as the pointer's range and NOT the sticks' signed, centered
// one - a trigger has no centered rest position to dead-zone around either.
// One device can now declare two differently-shaped absinfo ranges at once
// (absAxes+absMin/Max/Fuzz/Flat for the sticks, triggerAxes+triggerMin/Max/
// Fuzz/Flat for the triggers) because buildUserDev fills each axis's four
// absinfo slots (absmax/absmin/absfuzz/absflat) independently, keyed by its
// own ABS_* code - nothing about the wire format requires one shared range
// per device, only per axis.
type uinputDeviceSpec struct {
	name      string
	productID uint16
	// absAxes lists the ABS_* codes (see codes.go) this device should
	// report a range for. Nil for the keyboard device, which has no axes
	// at all.
	absAxes []uint16
	// absMin, absMax, absFuzz, absFlat are applied to every axis named in
	// absAxes. Ignored (and left zero) when absAxes is empty.
	absMin, absMax, absFuzz, absFlat int32
	// triggerAxes lists the ABS_* codes for the trigger axes (absZ/absRZ),
	// declared separately from absAxes because they need a DIFFERENT range -
	// see this type's doc comment above. Nil for every device except the
	// gamepad.
	triggerAxes []uint16
	// triggerMin, triggerMax, triggerFuzz, triggerFlat are applied to every
	// axis named in triggerAxes. Ignored (and left zero) when triggerAxes is
	// empty.
	triggerMin, triggerMax, triggerFuzz, triggerFlat int32
}

// buildUserDev serialises a struct uinput_user_dev (linux/uinput.h) as raw
// bytes, field by field, rather than casting a Go struct through
// unsafe.Pointer - that would depend on Go's struct layout/padding rules
// happening to match the kernel's C struct exactly, which this avoids
// needing to prove. Field order and sizes:
//
//	char name[80]; struct input_id id (4x uint16); __u32 ff_effects_max;
//	__s32 absmax[64]; __s32 absmin[64]; __s32 absfuzz[64]; __s32 absflat[64];
//
// Only the axes spec.absAxes/spec.triggerAxes name get a non-zero range;
// every other slot stays 0, which is correct because UI_SET_ABSBIT was
// never called for those codes - the kernel won't expose them as available
// axes on the created device regardless of what these arrays hold. Every
// named axis gets fuzz and flat set alongside min/max (not just min/max) -
// an axis with a declared range but no flat/fuzz is a real, if lesser,
// version of the same "undeclared axis" misbehaviour this whole fix is
// about: SDL and games read flat as the stick's dead zone, and a zero dead
// zone means electrical noise at rest reads as constant tiny stick
// movement. absAxes and triggerAxes are filled by two independent loops
// writing into the SAME four arrays, keyed by each axis's own ABS_* code -
// so a device (the gamepad) can carry the sticks' signed range and the
// triggers' unsigned range simultaneously without either overwriting the
// other's slots.
func buildUserDev(spec uinputDeviceSpec) []byte {
	buf := new(bytes.Buffer)

	var name [80]byte
	copy(name[:], spec.name)
	buf.Write(name[:])

	binary.Write(buf, binary.NativeEndian, uint16(busUSB))
	binary.Write(buf, binary.NativeEndian, uint16(vendorID))
	binary.Write(buf, binary.NativeEndian, uint16(spec.productID))
	binary.Write(buf, binary.NativeEndian, uint16(1)) // version

	binary.Write(buf, binary.NativeEndian, uint32(0)) // ff_effects_max

	var absMax, absMin, absFuzz, absFlat [absCount]int32
	for _, code := range spec.absAxes {
		absMax[code] = spec.absMax
		absMin[code] = spec.absMin
		absFuzz[code] = spec.absFuzz
		absFlat[code] = spec.absFlat
	}
	for _, code := range spec.triggerAxes {
		absMax[code] = spec.triggerMax
		absMin[code] = spec.triggerMin
		absFuzz[code] = spec.triggerFuzz
		absFlat[code] = spec.triggerFlat
	}
	binary.Write(buf, binary.NativeEndian, absMax)
	binary.Write(buf, binary.NativeEndian, absMin)
	binary.Write(buf, binary.NativeEndian, absFuzz)
	binary.Write(buf, binary.NativeEndian, absFlat)

	return buf.Bytes()
}

// buildEvent serialises a struct input_event (linux/input.h) as raw bytes:
// struct timeval time (2x int64 on the 64-bit archs this package targets -
// linux/amd64 and linux/arm64, both use 8-byte `long`); __u16 type; __u16
// code; __s32 value. 24 bytes total, matching the kernel's own layout on
// those architectures.
//
// The timestamp is left zeroed - uinput's own event injection
// (drivers/input/misc/uinput.c) re-timestamps the event from the kernel's
// own clock on the way in, so a caller-supplied value is conventionally
// zero and simply ignored.
func buildEvent(evType, code uint16, value int32) []byte {
	buf := new(bytes.Buffer)
	binary.Write(buf, binary.NativeEndian, int64(0)) // tv_sec
	binary.Write(buf, binary.NativeEndian, int64(0)) // tv_usec
	binary.Write(buf, binary.NativeEndian, evType)
	binary.Write(buf, binary.NativeEndian, code)
	binary.Write(buf, binary.NativeEndian, value)
	return buf.Bytes()
}
