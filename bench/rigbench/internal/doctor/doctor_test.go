package doctor

import (
	"encoding/json"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/bunnystrike/rigbench/internal/platform"

	"github.com/bunnystrike/rigbench/internal/input"
)

func goodRoot() fstest.MapFS {
	return fstest.MapFS{
		"proc/cpuinfo":                            &fstest.MapFile{Data: []byte("processor\t: 0\nmodel name\t: Test CPU\n")},
		"proc/meminfo":                            &fstest.MapFile{Data: []byte("MemTotal:       16384000 kB\n")},
		"sys/class/dmi/id/board_vendor":           &fstest.MapFile{Data: []byte("Test\n")},
		"sys/class/dmi/id/board_name":             &fstest.MapFile{Data: []byte("Board\n")},
		"sys/bus/pci/devices/0000:03:00.0/class":  &fstest.MapFile{Data: []byte("0x030000\n")},
		"sys/bus/pci/devices/0000:03:00.0/vendor": &fstest.MapFile{Data: []byte("0x1002\n")},
		"sys/bus/pci/devices/0000:03:00.0/device": &fstest.MapFile{Data: []byte("0x7481\n")},
		"sys/class/hwmon/hwmon0/name":             &fstest.MapFile{Data: []byte("amdgpu\n")},
		"sys/class/hwmon/hwmon0/power1_average":   &fstest.MapFile{Data: []byte("100000000\n")},
		"etc/os-release":                          &fstest.MapFile{Data: []byte("ID=arch\n")},
		"proc/sys/kernel/osrelease":               &fstest.MapFile{Data: []byte("6.9.0\n")},
	}
}

func TestReportCoversEveryRequiredCheck(t *testing.T) {
	r := Run(goodRoot(), "")
	want := []string{"device", "platform", "gpu_sensor", "power_source", "steam_packaging", "input"}
	for _, name := range want {
		if !hasCheck(r, name) {
			t.Errorf("report missing required check %q", name)
		}
	}
}

func TestMissingGPUSensorFails(t *testing.T) {
	root := goodRoot()
	delete(root, "sys/class/hwmon/hwmon0/name")
	delete(root, "sys/class/hwmon/hwmon0/power1_average")

	r := Run(root, "")
	if r.OK() {
		t.Fatal("OK() = true with no GPU sensor; a plan must not run blind")
	}
	if !strings.Contains(r.String(), "gpu_sensor") {
		t.Error("String() should name the failing check")
	}
}

func TestNoWallMeterWarnsButDoesNotFail(t *testing.T) {
	r := Run(goodRoot(), "")
	for _, c := range r.Checks {
		if c.Name == "power_source" && c.Status == "fail" {
			t.Fatal("absent wall meter must warn, not fail - gpu-only power is still usable, just not comparable")
		}
	}
}

func hasCheck(r Report, name string) bool {
	for _, c := range r.Checks {
		if c.Name == name {
			return true
		}
	}
	return false
}

// --- Additional coverage for the four things the brief could not know ---

// A GPU hwmon node can exist while lacking power1_average specifically -
// sensors.NewHwmon only checks the node's `name` file, so it would still
// succeed here. Without a field-level check, sensors.hwmon.Read silently
// leaves GPUPowerW at 0 forever: data-shaped, not absence-shaped. doctor
// must catch this on its own, distinctly from gpu_sensor, and it must still
// block the plan.
func TestGPUPowerFieldMissingFailsEvenWhenNodePresent(t *testing.T) {
	root := goodRoot()
	delete(root, "sys/class/hwmon/hwmon0/power1_average")

	r := Run(root, "")

	for _, c := range r.Checks {
		if c.Name == "gpu_sensor" && c.Status == StatusFail {
			t.Fatal("gpu_sensor should still see the node itself; the missing field is a separate check")
		}
	}

	found := false
	for _, c := range r.Checks {
		if c.Name == "gpu_power_field" {
			found = true
			if c.Status != StatusFail {
				t.Errorf("gpu_power_field status = %q, want fail - a node lacking power1_average must not pass silently", c.Status)
			}
		}
	}
	if !found {
		t.Fatal("report missing gpu_power_field check")
	}
	if r.OK() {
		t.Fatal("OK() = true with power1_average missing; the field-level gap must block a plan just like a missing node")
	}
}

// A GPU node with everything present must pass the field check and report
// the value it read, not just "ok".
func TestGPUPowerFieldPresentPasses(t *testing.T) {
	r := Run(goodRoot(), "")
	for _, c := range r.Checks {
		if c.Name == "gpu_power_field" {
			if c.Status != StatusOK {
				t.Errorf("gpu_power_field status = %q, want ok; detail=%q", c.Status, c.Detail)
			}
			if !strings.Contains(c.Detail, "W") {
				t.Errorf("gpu_power_field detail = %q, want it to show the read wattage", c.Detail)
			}
			return
		}
	}
	t.Fatal("report missing gpu_power_field check")
}

// gpu_clock must print the actual converted value (not just pass/fail) and
// treat a plausible Device-A-range MHz figure as ok.
func TestGPUClockReportsConvertedValue(t *testing.T) {
	root := goodRoot()
	// 811 MHz - the low end of the range MangoHud measured on Device A -
	// expressed as the raw Hz value freq1_input is assumed to hold.
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("811000000\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusOK {
		t.Errorf("gpu_clock status = %q, want ok for a plausible 811 MHz reading; detail=%q", clock.Status, clock.Detail)
	}
	if !strings.Contains(clock.Detail, "811") {
		t.Errorf("gpu_clock detail = %q, want it to show the actual converted MHz value", clock.Detail)
	}
}

// If freq1_input turned out to already be in a different unit, the /1e6
// conversion this codebase assumes would produce an absurd value (e.g.
// ~0.000811 MHz instead of ~811). doctor must flag that, not report "ok".
func TestGPUClockFlagsImplausibleValue(t *testing.T) {
	root := goodRoot()
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("811\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusWarn {
		t.Errorf("gpu_clock status = %q, want warn for an implausible converted value; detail=%q", clock.Status, clock.Detail)
	}
}

// gpu_clock is a unit-verification aid, not a blocking check - the whole
// point is that the unit question is still open, so doctor must not
// unilaterally fail a run over it.
func TestGPUClockNeverFailsTheReport(t *testing.T) {
	root := goodRoot()
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("811\n")}
	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status == StatusFail {
		t.Error("gpu_clock must never report fail - an unverified unit warns, it does not block a plan")
	}
}

// A zero clock reading on an idle GPU is expected, not a defect - this is
// the real Steam Machine case (the findings log): amdgpu powers the shader clock
// down to 0 at idle. `rigbench doctor` will almost always run on an idle
// machine, so this must report ok, not warn - a check that cries wolf on
// every run trains the operator to ignore it.
func TestGPUClockZeroAtIdleIsOK(t *testing.T) {
	root := goodRoot()
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("0\n")}
	root["sys/class/hwmon/hwmon0/device/gpu_busy_percent"] = &fstest.MapFile{Data: []byte("0\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusOK {
		t.Errorf("gpu_clock status = %q, want ok - a zero clock at idle is expected, not a defect; detail=%q", clock.Status, clock.Detail)
	}
	if strings.Contains(clock.Detail, "LOOKS WRONG") {
		t.Errorf("gpu_clock detail = %q, must not claim anything looks wrong for an idle zero reading", clock.Detail)
	}
	if !strings.Contains(clock.Detail, "UNVERIFIED") {
		t.Errorf("gpu_clock detail = %q, want it to say the Hz assumption still needs a loaded reading", clock.Detail)
	}
}

// A zero clock reading while the GPU is genuinely busy is the suspicious
// case - it must still warn.
func TestGPUClockZeroWhileBusyWarns(t *testing.T) {
	root := goodRoot()
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("0\n")}
	root["sys/class/hwmon/hwmon0/device/gpu_busy_percent"] = &fstest.MapFile{Data: []byte("87\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusWarn {
		t.Errorf("gpu_clock status = %q, want warn - a zero clock while the GPU is busy is genuinely suspicious; detail=%q", clock.Status, clock.Detail)
	}
	if !strings.Contains(clock.Detail, "NOT idle") {
		t.Errorf("gpu_clock detail = %q, want it to say the GPU is not idle", clock.Detail)
	}
}

// A zero clock reading with idle state unreadable (no gpu_busy_percent, e.g.
// an older driver) must not be silently upgraded to ok - it should say
// plainly that idle state is unknown.
func TestGPUClockZeroWithUnknownIdleStateWarns(t *testing.T) {
	root := goodRoot()
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("0\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusWarn {
		t.Errorf("gpu_clock status = %q, want warn when idle state can't be determined; detail=%q", clock.Status, clock.Detail)
	}
	if !strings.Contains(clock.Detail, "could not be determined") {
		t.Errorf("gpu_clock detail = %q, want it to say idle state could not be determined", clock.Detail)
	}
}

// A non-zero reading near the device's real DPM ceiling (parsed from
// pp_dpm_sclk, not a hardcoded range) confirms the hertz assumption.
func TestGPUClockNonZeroConfirmsHertzAgainstDPMCeiling(t *testing.T) {
	root := goodRoot()
	// 2209 MHz expressed as raw Hz - matches the DPM ceiling below.
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("2209000000\n")}
	root["sys/class/hwmon/hwmon0/device/pp_dpm_sclk"] = &fstest.MapFile{Data: []byte("0: 255Mhz\n1: 0Mhz\n2: 2209Mhz *\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusOK {
		t.Errorf("gpu_clock status = %q, want ok; detail=%q", clock.Status, clock.Detail)
	}
	if !strings.Contains(clock.Detail, "2209") {
		t.Errorf("gpu_clock detail = %q, want it to cite the parsed DPM ceiling", clock.Detail)
	}
	if !strings.Contains(clock.Detail, "CONFIRMS") {
		t.Errorf("gpu_clock detail = %q, want it to say the reading confirms the hertz assumption", clock.Detail)
	}
}

// A non-zero reading roughly 1e6 off the DPM ceiling (the shape a
// missing/extra divisor would produce) refutes the hertz assumption instead
// of just printing a number.
func TestGPUClockNonZeroRefutesHertzAgainstDPMCeiling(t *testing.T) {
	root := goodRoot()
	// Already-MHz value read through the /1e6 hertz assumption lands ~1e6x
	// below the real 2209 MHz ceiling.
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("2209\n")}
	root["sys/class/hwmon/hwmon0/device/pp_dpm_sclk"] = &fstest.MapFile{Data: []byte("0: 255Mhz\n1: 0Mhz\n2: 2209Mhz *\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusWarn {
		t.Errorf("gpu_clock status = %q, want warn; detail=%q", clock.Status, clock.Detail)
	}
	if !strings.Contains(clock.Detail, "REFUTES") {
		t.Errorf("gpu_clock detail = %q, want it to say the reading refutes the hertz assumption", clock.Detail)
	}
}

// pp_dpm_sclk is amdgpu-specific; when it's absent (a different vendor, or
// just not present) the check must fall back cleanly to the hardcoded range
// rather than failing to check anything.
func TestGPUClockFallsBackToHardcodedRangeWithoutDPM(t *testing.T) {
	root := goodRoot()
	root["sys/class/hwmon/hwmon0/freq1_input"] = &fstest.MapFile{Data: []byte("811000000\n")}

	r := Run(root, "")
	clock, ok := findCheck(r, "gpu_clock")
	if !ok {
		t.Fatal("report missing gpu_clock check")
	}
	if clock.Status != StatusOK {
		t.Errorf("gpu_clock status = %q, want ok for a plausible reading with no DPM data; detail=%q", clock.Status, clock.Detail)
	}
	if strings.Contains(clock.Detail, "DPM ceiling") {
		t.Errorf("gpu_clock detail = %q, must not claim a DPM ceiling when pp_dpm_sclk is absent", clock.Detail)
	}
}

// Session mode is a platform discriminator on par with the OS: a desktop
// session must warn, loudly, that it is not how games are normally played.
func TestSessionModeWarnsInDesktop(t *testing.T) {
	c := checkSessionMode("wayland")
	if c.Status != StatusWarn {
		t.Errorf("checkSessionMode(wayland) status = %q, want warn", c.Status)
	}
	if !strings.Contains(c.Detail, "NOT the configuration games are normally played in") {
		t.Errorf("checkSessionMode(wayland) detail = %q, want it to say desktop mode isn't normal play conditions", c.Detail)
	}
}

// TestSessionModeUnknownIsHonestNotDesktop guards the SSH false-claim defect:
// platform.Detect reports "unknown" when it cannot confirm a real session
// (e.g. probed over SSH, where $XDG_SESSION_TYPE=tty describes the SSH shell,
// not the display). doctor must say plainly that the session could not be
// determined - it must NOT fall into the "desktop mode (session=unknown)"
// message, which would assert something it cannot know.
func TestSessionModeUnknownIsHonestNotDesktop(t *testing.T) {
	c := checkSessionMode("unknown")
	if c.Status != StatusWarn {
		t.Errorf("checkSessionMode(unknown) status = %q, want warn", c.Status)
	}
	if strings.Contains(c.Detail, "desktop mode") {
		t.Errorf("checkSessionMode(unknown) detail = %q, must not claim desktop mode when the session could not be determined", c.Detail)
	}
	if !strings.Contains(c.Detail, "could not determine") {
		t.Errorf("checkSessionMode(unknown) detail = %q, want it to say plainly the session could not be determined", c.Detail)
	}
}

func TestSessionModeOKInGameMode(t *testing.T) {
	c := checkSessionMode("gamescope")
	if c.Status != StatusOK {
		t.Errorf("checkSessionMode(gamescope) status = %q, want ok", c.Status)
	}
}

// The report's session line must be prominent (near the top, human-legible)
// rather than buried - this is what an operator reads over SSH at 1am.
func TestStringSurfacesSessionModeProminently(t *testing.T) {
	r := Run(goodRoot(), "")
	out := r.String()
	sessionLineIdx := strings.Index(out, "session:")
	firstCheckIdx := strings.Index(out, "[")
	if sessionLineIdx == -1 {
		t.Fatal("String() does not mention session mode at all")
	}
	if firstCheckIdx != -1 && sessionLineIdx > firstCheckIdx {
		t.Error("session mode should appear before the per-check list, not buried after it")
	}
}

// sessionLabel is what String() prints on the headline "session:" line - it
// must be just as honest as checkSessionMode about an undetermined session.
func TestSessionLabelUnknownIsHonestNotDesktop(t *testing.T) {
	label := sessionLabel("unknown")
	if strings.Contains(label, "desktop mode") {
		t.Errorf("sessionLabel(unknown) = %q, must not claim desktop mode", label)
	}
	if !strings.Contains(label, "could not be determined") {
		t.Errorf("sessionLabel(unknown) = %q, want it to say the session could not be determined", label)
	}
}

// `rigbench doctor --json` (cmd/rigbench/main.go) marshals Report straight
// to stdout for a script to parse, so the struct's json tags carry the whole
// contract: this confirms the round trip keeps device id, platform id and
// the check list intact rather than silently dropping a field (e.g. an
// untagged struct field marshals under its Go name instead of vanishing, but
// a field that's merely unexported would vanish with no marshal error at
// all - this test is the guard against that).
func TestReportJSONRoundTrip(t *testing.T) {
	r := Run(goodRoot(), "")

	b, err := json.Marshal(r)
	if err != nil {
		t.Fatalf("json.Marshal(Report): %v", err)
	}

	var got Report
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("json.Unmarshal(Report): %v", err)
	}

	if got.Device.ID != r.Device.ID {
		t.Errorf("round-tripped Device.ID = %q, want %q", got.Device.ID, r.Device.ID)
	}
	if got.Platform.ID != r.Platform.ID {
		t.Errorf("round-tripped Platform.ID = %q, want %q", got.Platform.ID, r.Platform.ID)
	}
	if len(got.Checks) != len(r.Checks) {
		t.Fatalf("round-tripped %d checks, want %d", len(got.Checks), len(r.Checks))
	}
	for i, c := range r.Checks {
		if got.Checks[i] != c {
			t.Errorf("round-tripped Checks[%d] = %+v, want %+v", i, got.Checks[i], c)
		}
	}
}

// A failing check must be visible IN the JSON payload itself, not just
// inferable from the process exit code - a caller parsing the report (rather
// than branching on $?) needs to see which check failed and why.
func TestReportJSONSurfacesFailingCheck(t *testing.T) {
	root := goodRoot()
	delete(root, "sys/class/hwmon/hwmon0/name")
	delete(root, "sys/class/hwmon/hwmon0/power1_average")

	r := Run(root, "")
	if r.OK() {
		t.Fatal("test setup: expected a failing report (no GPU sensor)")
	}

	b, err := json.Marshal(r)
	if err != nil {
		t.Fatalf("json.Marshal(Report): %v", err)
	}

	var got Report
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("json.Unmarshal(Report): %v", err)
	}

	found := false
	for _, c := range got.Checks {
		if c.Name == "gpu_sensor" {
			found = true
			if c.Status != StatusFail {
				t.Errorf("gpu_sensor status in marshaled report = %q, want %q", c.Status, StatusFail)
			}
			if c.Detail == "" {
				t.Error("gpu_sensor detail in marshaled report is empty; the failure reason must be visible in the JSON")
			}
		}
	}
	if !found {
		t.Fatal("marshaled report does not contain the gpu_sensor check at all")
	}
}

func findCheck(r Report, name string) (Check, bool) {
	for _, c := range r.Checks {
		if c.Name == name {
			return c, true
		}
	}
	return Check{}, false
}

// --- input check (plan §A4b: "/dev/uinput must be writable by the run
// user"; doctor "should check it and report, exactly as it does for the
// GPU power field") ---
//
// These tests drive checkInput's formatting logic via the uinputStatus seam
// rather than the real filesystem, because the real answer depends on the
// machine running `go test` (this repo's own dev machine has no
// /dev/uinput at all; a real Linux box's answer depends on whether the ACL
// from the findings log happens to be present) - none of that should change
// whether these specific present/writable/absent combinations are reported
// correctly.

func withUinputStatus(t *testing.T, st input.Status) {
	t.Helper()
	orig := uinputStatus
	uinputStatus = func() input.Status { return st }
	t.Cleanup(func() { uinputStatus = orig })
}

func TestInputPresentAndWritableIsOK(t *testing.T) {
	withUinputStatus(t, input.Status{Present: true, Writable: true, Detail: "/dev/uinput exists and is writable by the current user"})

	c := checkInput()
	if c.Status != StatusOK {
		t.Errorf("checkInput() status = %q, want ok; detail=%q", c.Status, c.Detail)
	}
	if !strings.Contains(c.Detail, "writable") {
		t.Errorf("checkInput() detail = %q, want it to report the writable detail", c.Detail)
	}
}

func TestInputPresentButNotWritableWarns(t *testing.T) {
	withUinputStatus(t, input.Status{Present: true, Writable: false, Detail: "/dev/uinput exists but is not writable by the current user (access: permission denied)"})

	c := checkInput()
	if c.Status != StatusWarn {
		t.Errorf("checkInput() status = %q, want warn - unwritable uinput must not block a plan", c.Status)
	}
	if !strings.Contains(c.Detail, "not writable") {
		t.Errorf("checkInput() detail = %q, want it to explain why", c.Detail)
	}
}

func TestInputAbsentWarnsNotFails(t *testing.T) {
	withUinputStatus(t, input.Status{Present: false, Writable: false, Detail: "/dev/uinput does not exist"})

	r := Run(goodRoot(), "")
	c, ok := findCheck(r, "input")
	if !ok {
		t.Fatal("report missing input check")
	}
	if c.Status != StatusWarn {
		t.Errorf("input check status = %q, want warn", c.Status)
	}
	if !r.OK() {
		t.Fatal("OK() = false with no /dev/uinput; a missing input device must not block a plan that doesn't need one")
	}
}

func TestInputNeverFails(t *testing.T) {
	for _, st := range []input.Status{
		{Present: false, Writable: false, Detail: "absent"},
		{Present: true, Writable: false, Detail: "present, not writable"},
		{Present: true, Writable: true, Detail: "present, writable"},
	} {
		withUinputStatus(t, st)
		if c := checkInput(); c.Status == StatusFail {
			t.Errorf("checkInput() with %+v = fail, want it to never fail (warn at worst)", st)
		}
	}
}

// TestPlatformDetailNamesOSProvenance pins that the operator-facing platform
// line actually PRINTS the version, build and update track.
//
// This is not cosmetic. steamos_version has been collected in platform.Info
// all along, but the doctor line never showed it - which is exactly why nobody
// noticed the track was missing entirely until an operator asked (2026-08-26,
// with the box sitting on `beta`). Provenance that is collected but never
// displayed does not get checked.
func TestPlatformDetailNamesOSProvenance(t *testing.T) {
	got := platformDetail(platform.Info{
		OS: "steamos", Kernel: "6.18.42-valve2", SteamPackaging: "native",
		Session: "gamescope", SteamOSVersion: "3.8.25",
		SteamOSBuildID: "20260807.2", SteamOSBranch: "beta", ID: "2320b54b3e8410f3",
	})
	for _, want := range []string{
		"steamos", "kernel=6.18.42-valve2", "steam=native", "session=gamescope",
		"os_version=3.8.25", "os_build=20260807.2", "branch=beta",
		"id=2320b54b3e8410f3",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("platform detail %q does not contain %q", got, want)
		}
	}
}

// TestPlatformDetailOmitsUnknownProvenance: on a machine where the track and
// build are unknown (any non-SteamOS host), the line must simply not mention
// them rather than printing an empty "branch=", which reads as a real answer.
func TestPlatformDetailOmitsUnknownProvenance(t *testing.T) {
	got := platformDetail(platform.Info{
		OS: "ubuntu", Kernel: "6.8.0-generic", SteamPackaging: "flatpak",
		Session: "desktop", ID: "abc123",
	})
	for _, absent := range []string{"branch=", "os_build=", "os_version="} {
		if strings.Contains(got, absent) {
			t.Errorf("platform detail %q printed %q with no value behind it", got, absent)
		}
	}
}
