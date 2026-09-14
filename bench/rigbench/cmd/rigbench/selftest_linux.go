//go:build linux

// This file backs `rigbench input-selftest` on Linux, the only platform
// where internal/input.Uinput does anything (see selftest_other.go for the
// stub everywhere else). It exists because the uinput backend
// (internal/input/backend_uinput_linux.go) has never run against a real
// /dev/uinput - it was written and unit-tested on a Mac dev machine, which
// has no such device at all - so it needs a way to be verified, by hand, on
// whatever Linux box it eventually runs on. Every new machine added to the
// fleet needs this too: /dev/uinput permission (device node mode bits vs a
// POSIX ACL grant - see input.Status's doc comment) varies by distro and
// image.
//
// Every step below prints what it did and what it found BEFORE moving on,
// rather than only reporting a final verdict - this is meant to be read over
// SSH, possibly at 1am, so a human staring at the output needs to see
// exactly which step failed, not just that something did.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/input"
)

// procInputDevices is the kernel's live list of registered input devices.
// Reading it directly - both after create and after close - is what makes
// this command self-verifying rather than just instructing the operator to
// go check it themselves (though the instruction is printed too, as a
// fallback for a kernel/procfs oddity this command's own parsing might miss).
const procInputDevices = "/proc/bus/input/devices"

// enumerationSettleDelay is how long input-selftest waits, in ADDITION to
// the settle delay input.NewUinput already applies internally (see
// backend_uinput_linux.go's deviceSettleDelay), before reading
// /proc/bus/input/devices to check the device is visible - and, mirrored
// after Close, before checking it is gone. The two delays guard different
// things: NewUinput's protects the first event WRITE from being dropped;
// this one protects THIS COMMAND's own READ of /proc from racing the
// kernel's publish (or retraction) of the device. Reusing the same duration
// for both directions is deliberate symmetry, not a claim that create and
// destroy are equally fast - it is just a generous, cheap margin either way.
const enumerationSettleDelay = 500 * time.Millisecond

func runInputSelftest(args []string) int {
	fs := flag.NewFlagSet("input-selftest", flag.ExitOnError)
	withKeys := fs.Bool("keys", false, "also emit a few harmless keyboard key presses (Up, Enter). "+
		"Leave this off unless you know nothing is focused that could react to them - a stray Enter or "+
		"Escape into a focused window could do something unwanted.")
	_ = fs.Parse(args)

	fmt.Println("rigbench input-selftest")
	fmt.Println("creates three virtual devices via uinput - a keyboard, a gamepad, and an")
	fmt.Println("absolute pointer - kept separate so libinput and SDL each classify them")
	fmt.Println("correctly (see internal/input/backend_uinput_linux.go's package doc) -")
	fmt.Println("confirms the kernel sees all three, emits a harmless input sequence, then")
	fmt.Println("tears all three down and confirms they're gone.")
	fmt.Println()

	ok := true

	// Step 1: report /dev/uinput's state BEFORE attempting anything else -
	// if this fails, every later step would fail for the same root cause,
	// so there is no point continuing.
	st := input.UinputStatus()
	fmt.Printf("[1/5] /dev/uinput: %s\n", st.Detail)
	if !st.Writable {
		fmt.Println()
		fmt.Println("RESULT: FAIL - /dev/uinput is not writable by the current user; cannot proceed")
		return 1
	}

	// Step 2: create all three virtual devices.
	fmt.Printf("[2/5] creating virtual devices %q, %q, and %q ... ",
		input.KeyboardDeviceName, input.GamepadDeviceName, input.PointerDeviceName)
	dev, err := input.NewUinput()
	if err != nil {
		fmt.Println("FAIL")
		fmt.Printf("      %v\n", err)
		fmt.Println()
		fmt.Println("RESULT: FAIL - could not create the virtual devices")
		return 1
	}
	fmt.Println("ok")

	// From here on the device exists and MUST be closed before this
	// function returns, whatever else fails - a leaked device is exactly
	// the failure mode step 5 checks for, and it would persist until this
	// process exits (see Uinput.Close's doc comment). closeDev is called
	// explicitly in step 5 (where its result is part of the report) and is
	// idempotent, so this deferred call is purely a safety net.
	closed := false
	closeDev := func() error {
		if closed {
			return nil
		}
		closed = true
		return dev.Close()
	}
	defer closeDev()

	// Step 3: confirm enumeration by reading /proc ourselves - "check
	// /proc/bus/input/devices" is not left as an instruction to the
	// operator when this command can just do it. All three devices are
	// checked; any one missing is a failure.
	fmt.Printf("[3/5] waiting %s for the kernel to publish all three devices, then reading %s ...\n",
		enumerationSettleDelay, procInputDevices)
	time.Sleep(enumerationSettleDelay)
	if !checkDevicesVisible(true) {
		ok = false
	}

	// Step 4: emit a deliberately harmless sequence - gamepad buttons and a
	// stick move always; keyboard keys only with --keys (see the flag's
	// help text for why).
	fmt.Println("[4/5] emitting a harmless input sequence ...")
	if err := emitSelftestSequence(dev, *withKeys); err != nil {
		fmt.Printf("      FAIL: %v\n", err)
		ok = false
	} else {
		fmt.Println("      ok")
	}

	// Step 5: close and confirm teardown. A device that never disappears
	// from /proc/bus/input/devices is a real failure mode - it silently
	// persists (and confuses the next run on the same machine) even though
	// every step above reported success, so this is checked with the same
	// rigor as step 3's create-side check, not assumed from Close()
	// returning nil.
	fmt.Println("[5/5] closing all three devices and confirming teardown ...")
	if err := closeDev(); err != nil {
		fmt.Printf("      FAIL: close failed: %v\n", err)
		ok = false
	} else {
		fmt.Println("      devices closed")
	}
	time.Sleep(enumerationSettleDelay)
	if !checkDevicesVisible(false) {
		ok = false
	}

	// The absence of a libinput classification complaint is the actual
	// signal this whole command exists to help confirm, and it is NOT
	// something this process can check itself - that error is logged by
	// gamescope's own journal (wlserver/libinput), a separate process this
	// command has no access to. Every step above passing does not by
	// itself prove the fix holds; say so explicitly rather than implying
	// RESULT: ok is the last word.
	fmt.Println()
	fmt.Println("Every step above only confirms the two devices were created, seen by the")
	fmt.Println("kernel, and torn down cleanly - it does NOT by itself prove gamescope's")
	fmt.Println("compositor accepted their events without complaint. Cross-check the")
	fmt.Println("compositor's own log for the failure this command was built to catch:")
	fmt.Println("  journalctl --user -u gamescope-session -S -2min | grep -i 'libinput bug'")
	fmt.Println("(or the equivalent gamescope-session journal on this box). Any hit there -")
	fmt.Println("e.g. \"Event for missing capability CAP_POINTER\" - means a device is still")
	fmt.Println("being misclassified even if every step above said ok.")

	fmt.Println()
	if ok {
		fmt.Println("RESULT: ok - uinput input automation works on this machine")
		return 0
	}
	fmt.Println("RESULT: FAIL - see the step(s) marked FAIL above")
	return 1
}

// checkDevicesVisible reads /proc/bus/input/devices once and reports
// whether the keyboard, gamepad, and pointer device names all match
// wantVisible (true after create, false after teardown), printing a line
// per device either way. It returns overall ok - false if any device's
// visibility didn't match what was expected, or if /proc could not be read
// at all.
func checkDevicesVisible(wantVisible bool) bool {
	names := []string{input.KeyboardDeviceName, input.GamepadDeviceName, input.PointerDeviceName}
	ok := true
	for _, name := range names {
		visible, err := deviceVisible(name)
		switch {
		case err != nil:
			fmt.Printf("      could not read %s for %q: %v\n", procInputDevices, name, err)
			fmt.Printf("      check it yourself: grep -A5 %q %s\n", name, procInputDevices)
			ok = false
		case visible && wantVisible:
			fmt.Printf("      ok - %q is visible in %s\n", name, procInputDevices)
		case visible && !wantVisible:
			fmt.Printf("      FAIL - %q is STILL visible in %s after Close - the device leaked\n", name, procInputDevices)
			ok = false
		case !visible && wantVisible:
			fmt.Printf("      FAIL - %q is NOT visible in %s\n", name, procInputDevices)
			ok = false
		default: // !visible && !wantVisible
			fmt.Printf("      ok - %q is gone from %s\n", name, procInputDevices)
		}
	}
	return ok
}

// emitSelftestSequence sends a few gamepad button presses and a stick move -
// always safe regardless of what has focus, since nothing on a normal
// desktop or in a game menu reacts to a gamepad it doesn't yet know is
// "real" input the way it might react to a keyboard key. Keyboard keys are
// only sent when withKeys is true (the --keys flag), and even then are
// limited to Up and Enter - representative of what a menu-navigation route
// actually sends (see internal/input/input.go's package doc), not an
// arbitrary key sweep.
func emitSelftestSequence(dev *input.Uinput, withKeys bool) error {
	const holdMs = 80

	buttons := []input.Button{input.ButtonA, input.ButtonB, input.ButtonStart}
	for _, b := range buttons {
		fmt.Printf("      button %s\n", b)
		if err := dev.Button(b, holdMs); err != nil {
			return fmt.Errorf("button %s: %w", b, err)
		}
	}

	fmt.Printf("      axis %s -> 0.50 and back to neutral\n", input.AxisLeftX)
	if err := dev.Axis(input.AxisLeftX, 0.5, holdMs); err != nil {
		return fmt.Errorf("axis %s: %w", input.AxisLeftX, err)
	}

	if !withKeys {
		fmt.Println("      --keys not set: skipping keyboard keys " +
			"(pass --keys once you're sure nothing is focused that could react to them)")
		return nil
	}

	fmt.Println("      --keys set: also emitting keyboard keys")
	keys := []input.KeyCode{input.KeyUp, input.KeyEnter}
	for _, k := range keys {
		fmt.Printf("      key %s\n", k)
		if err := dev.Key(k, holdMs); err != nil {
			return fmt.Errorf("key %s: %w", k, err)
		}
	}
	return nil
}

// deviceVisible reports whether a device named name currently appears in
// /proc/bus/input/devices - each device's block starts with an "I:" line and
// includes an "N: Name=\"...\"" line; matching on that exact quoted form
// avoids a false match against a substring of some unrelated device's name.
func deviceVisible(name string) (bool, error) {
	f, err := os.Open(procInputDevices)
	if err != nil {
		return false, err
	}
	defer f.Close()

	needle := fmt.Sprintf("Name=%q", name)
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if strings.Contains(sc.Text(), needle) {
			return true, nil
		}
	}
	return false, sc.Err()
}
