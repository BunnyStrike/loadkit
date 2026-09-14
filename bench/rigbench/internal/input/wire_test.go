package input

import (
	"bytes"
	"encoding/binary"
	"testing"
)

// TestBuildUserDevTriggerAndStickRangesCoexist locks in that a single
// uinputDeviceSpec carrying BOTH absAxes (the sticks' signed, centered
// range) and triggerAxes (the triggers' unsigned, dead-zone-free range) -
// the shape setupGamepad (backend_uinput_linux.go, Linux-only) builds for
// the real gamepad device - lands each axis's absmin/absmax/absfuzz/absflat
// in the RIGHT slot with the RIGHT range, and that the two ranges never
// bleed into each other's axes. This runs on every platform (see wire.go's
// doc comment) even though only the Linux backend ever calls buildUserDev
// against a real device - the same "test the pure logic everywhere, even
// though only Linux exercises it for real" pattern codes_test.go already
// uses for the evdev code tables.
func TestBuildUserDevTriggerAndStickRangesCoexist(t *testing.T) {
	spec := uinputDeviceSpec{
		name:        "test-device",
		productID:   0x1234,
		absAxes:     []uint16{absX, absY},
		absMin:      -32767,
		absMax:      32767,
		absFuzz:     16,
		absFlat:     128,
		triggerAxes: []uint16{absZ, absRZ},
		triggerMin:  0,
		triggerMax:  255,
		triggerFuzz: 0,
		triggerFlat: 0,
	}
	buf := buildUserDev(spec)
	absMax, absMin, absFuzz, absFlat := decodeAbsInfo(t, buf)

	// Sticks: signed, centered, with a dead zone - untouched by the
	// trigger's different range existing alongside it.
	for _, code := range []uint16{absX, absY} {
		if absMax[code] != 32767 || absMin[code] != -32767 {
			t.Errorf("stick axis %#x: absMax/absMin = %d/%d, want 32767/-32767", code, absMax[code], absMin[code])
		}
		if absFuzz[code] != 16 || absFlat[code] != 128 {
			t.Errorf("stick axis %#x: absFuzz/absFlat = %d/%d, want 16/128", code, absFuzz[code], absFlat[code])
		}
	}

	// Triggers: unsigned, rest at 0, no dead zone - NOT the sticks' signed
	// range. Getting this backwards (e.g. min=-255) would tell SDL/the game
	// the trigger has a negative half a real trigger can never report.
	for _, code := range []uint16{absZ, absRZ} {
		if absMax[code] != 255 || absMin[code] != 0 {
			t.Errorf("trigger axis %#x: absMax/absMin = %d/%d, want 255/0", code, absMax[code], absMin[code])
		}
		if absFuzz[code] != 0 || absFlat[code] != 0 {
			t.Errorf("trigger axis %#x: absFuzz/absFlat = %d/%d, want 0/0", code, absFuzz[code], absFlat[code])
		}
	}

	// Every other slot (an axis never declared for this device, e.g. absRX/
	// absRY here) stays zero - UI_SET_ABSBIT was never called for it, so a
	// non-zero range would be meaningless even if present.
	declared := map[uint16]bool{absX: true, absY: true, absZ: true, absRZ: true}
	for code := uint16(0); code < absCount; code++ {
		if declared[code] {
			continue
		}
		if absMax[code] != 0 || absMin[code] != 0 || absFuzz[code] != 0 || absFlat[code] != 0 {
			t.Errorf("undeclared axis %#x has non-zero absinfo: max=%d min=%d fuzz=%d flat=%d", code, absMax[code], absMin[code], absFuzz[code], absFlat[code])
		}
	}
}

// TestBuildUserDevNoAxesLeavesAbsInfoAllZero mirrors setupKeyboard's spec
// (no absAxes, no triggerAxes at all) - buildUserDev must not default any
// slot to a non-zero range just because a device declares no axes.
func TestBuildUserDevNoAxesLeavesAbsInfoAllZero(t *testing.T) {
	buf := buildUserDev(uinputDeviceSpec{name: "test-keyboard", productID: 0x0001})
	absMax, absMin, absFuzz, absFlat := decodeAbsInfo(t, buf)
	for code := uint16(0); code < absCount; code++ {
		if absMax[code] != 0 || absMin[code] != 0 || absFuzz[code] != 0 || absFlat[code] != 0 {
			t.Fatalf("axis %#x has non-zero absinfo on a no-axes spec: max=%d min=%d fuzz=%d flat=%d", code, absMax[code], absMin[code], absFuzz[code], absFlat[code])
		}
	}
}

// decodeAbsInfo parses buildUserDev's output back into the four absinfo
// arrays, mirroring the field layout documented on buildUserDev: char
// name[80]; struct input_id id (4x uint16); __u32 ff_effects_max; then the
// four [64]int32 arrays in absmax/absmin/absfuzz/absflat order.
func decodeAbsInfo(t *testing.T, buf []byte) (absMax, absMin, absFuzz, absFlat [absCount]int32) {
	t.Helper()
	const headerLen = 80 + 4*2 + 4 // name[80] + id(4x uint16) + ff_effects_max(uint32)
	wantLen := headerLen + 4*absCount*4
	if len(buf) != wantLen {
		t.Fatalf("buildUserDev output is %d bytes, want %d", len(buf), wantLen)
	}
	r := bytes.NewReader(buf[headerLen:])
	for _, arr := range []*[absCount]int32{&absMax, &absMin, &absFuzz, &absFlat} {
		if err := binary.Read(r, binary.NativeEndian, arr); err != nil {
			t.Fatalf("decode absinfo array: %v", err)
		}
	}
	return
}
