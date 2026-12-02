// Package doctor probes a machine and reports what is available. A plan
// refuses to run until doctor passes or its gaps are explicitly acknowledged
// (spec §A6); the report is stored in the platform record so an odd number
// months later traces back to a machine that was missing a sensor.
//
// The whole job of this package is to make absence visible. A check that
// passes when it should not is worse than no check at all, so several checks
// here deliberately go one level more specific than the packages they
// consume:
//
//   - gpu_sensor (sensors.NewHwmon) only confirms a GPU hwmon NODE exists.
//     gpu_power_field independently re-reads the specific power1_average FILE
//     inside that node, because a node that exists but lacks that one file
//     would make sensors.Sampler read 0 W forever - data-shaped, not
//     absence-shaped, and nothing downstream could tell the difference once
//     it is in a bundle. See checkGPUPowerField.
//   - gpu_clock does not just say "clock available" - it prints the actual
//     converted MHz value, because the conversion itself
//     (internal/sensors/hwmon.go: freq1_input assumed to be Hz, divided by
//     1e6) is UNVERIFIED against real hardware. A human staring at this
//     line at 1am is what settles it. See checkGPUClock.
//   - session_mode treats gamescope-vs-desktop as a platform discriminator
//     on par with the OS, not a footnote: the findings log records a game-mode
//     capture hard-capped at 60 fps against an uncapped desktop-mode
//     capture on the same hardware, so averaging the two would be
//     meaningless. See checkSessionMode.
package doctor

import (
	"fmt"
	"io/fs"
	"strconv"
	"strings"

	"github.com/bunnystrike/rigbench/internal/device"
	"github.com/bunnystrike/rigbench/internal/input"
	"github.com/bunnystrike/rigbench/internal/platform"
	"github.com/bunnystrike/rigbench/internal/sensors"
)

// uinputStatus is overridable in tests so checkInput's formatting logic can
// be exercised for the present/writable, present/not-writable and absent
// cases without depending on the real /dev/uinput of whatever machine runs
// `go test` - this repo's own dev machine is a Mac, which has no
// /dev/uinput at all, and even on Linux CI the writability answer would
// vary by whether the ACL from the findings log happens to be present.
var uinputStatus = input.UinputStatus

// Check statuses.
const (
	StatusOK   = "ok"
	StatusWarn = "warn"
	StatusFail = "fail"
)

// Check is one probe result.
type Check struct {
	Name   string `json:"name"`
	Status string `json:"status"`
	Detail string `json:"detail"`
}

// Report is a full environment probe, stored alongside a run's platform
// record so a later question about a run ("why is this efficiency figure
// off") can trace back to exactly what this machine did and did not have.
type Report struct {
	Checks   []Check       `json:"checks"`
	Device   device.Info   `json:"device"`
	Platform platform.Info `json:"platform"`
}

// gpuDrivers mirrors the unexported hwmon driver list in
// internal/sensors/hwmon.go (Task 12). It is duplicated here, not imported,
// because doctor needs to locate the GPU node's directory itself in order to
// probe individual FILES inside it (checkGPUPowerField, checkGPUClock) -
// sensors deliberately does not expose that directory to callers, since
// nothing outside sensors is supposed to need it for anything but reading
// samples.
var gpuDrivers = []string{"amdgpu", "nvidia", "i915", "xe"}

// Run probes the environment rooted at root (os.DirFS("/") in production;
// tests pass a fixture FS) and, if wallURL is non-empty, a wall meter at that
// URL.
func Run(root fs.FS, wallURL string) Report {
	var r Report

	dev, err := device.Detect(root)
	r.Device = dev
	r.add("device", err, fmt.Sprintf("%s / %s %s / %d logical cores / id=%s",
		dev.CPUModel, dev.BoardVendor, dev.BoardName, dev.CPULogicalCount, dev.ID))

	plat, err := platform.Detect(root)
	r.Platform = plat
	r.add("platform", err, platformDetail(plat))

	// Session mode gets its own headline check - see the package doc comment
	// and checkSessionMode.
	r.Checks = append(r.Checks, checkSessionMode(plat.Session))

	var srcs []sensors.Source

	gpuDir, gpuDriver, gpuErr := findGPUHwmon(root)
	if gpuErr != nil {
		r.Checks = append(r.Checks, Check{"gpu_sensor", StatusFail, gpuErr.Error()})
	} else {
		r.Checks = append(r.Checks, Check{"gpu_sensor", StatusOK,
			fmt.Sprintf("%s node found at /%s", gpuDriver, gpuDir)})
		if src, err := sensors.NewHwmon(root); err == nil {
			srcs = append(srcs, src)
		}
	}
	// Field-level checks run even when gpuDir is "" (they report their own
	// fail/warn for that case) so the report always names them - see
	// checkGPUPowerField and checkGPUClock.
	r.Checks = append(r.Checks, checkGPUPowerField(root, gpuDir))
	r.Checks = append(r.Checks, checkGPUClock(root, gpuDir))

	if wallURL != "" {
		w := sensors.NewWall(wallURL)
		if _, err := w.Read(); err == nil {
			srcs = append(srcs, w)
		} else {
			r.Checks = append(r.Checks, Check{"wall_meter", StatusWarn,
				fmt.Sprintf("configured but unreachable: %v", err)})
		}
	}

	r.Checks = append(r.Checks, checkPowerSource(sensors.PowerSource(srcs)))
	r.Checks = append(r.Checks, checkSteamPackaging(plat.SteamPackaging))
	r.Checks = append(r.Checks, checkInput())

	return r
}

// checkInput reports whether a uinput virtual device can be created on this
// machine - the prerequisite plan §A4b calls out explicitly: "/dev/uinput
// must be writable by the run user." Absence or unwritability warns rather
// than fails: plenty of plans need no scripted input at all (spec: "a
// missing or unwritable /dev/uinput is a warn, not a fail - plans that need
// no input still run fine"), so this must not block a run the way
// gpu_sensor/gpu_power_field do.
func checkInput() Check {
	st := uinputStatus()
	switch {
	case st.Writable:
		return Check{"input", StatusOK, st.Detail}
	default:
		return Check{"input", StatusWarn, st.Detail +
			" - a plan needing scripted input (route automation) will have none available; " +
			"plans that don't need input still run fine"}
	}
}

// findGPUHwmon walks sys/class/hwmon the same way sensors.NewHwmon does and
// returns the matched node's directory (e.g. "sys/class/hwmon/hwmon5") and
// driver name. Returns dir=="" with a non-nil error when no GPU node is
// found; callers that need to probe a field pass dir straight through to
// checkGPUPowerField/checkGPUClock, which treat "" as "nothing to check".
func findGPUHwmon(root fs.FS) (dir, driver string, err error) {
	entries, derr := fs.ReadDir(root, "sys/class/hwmon")
	if derr != nil {
		return "", "", fmt.Errorf("no hwmon nodes: %w", derr)
	}
	for _, e := range entries {
		d := "sys/class/hwmon/" + e.Name()
		b, rerr := fs.ReadFile(root, d+"/name")
		if rerr != nil {
			continue
		}
		name := strings.TrimSpace(string(b))
		for _, gd := range gpuDrivers {
			if name == gd {
				return d, name, nil
			}
		}
	}
	return "", "", fmt.Errorf("no GPU hwmon node found (looked for %v)", gpuDrivers)
}

// checkGPUPowerField verifies power1_average - not just the node - is
// present and readable as the current user. A GPU hwmon node can exist while
// this one file is absent or root-only; sensors.NewHwmon has no way to see
// that (it only checks the node's `name` file), and sensors.hwmon.Read
// simply leaves Sample.GPUPowerW at its zero value when the file is missing
// - indistinguishable from a genuine 0 W reading. That silent 0 becomes an
// efficiency figure that LOOKS like data but is actually absence, which is
// exactly the failure mode this package exists to prevent. So this check is
// reported separately from gpu_sensor, and fails the report on its own even
// if the node itself was found.
//
// On Device A (the findings log, "Sensors (§H5)"), power1_average reads ~7000000
// (7 W) as the unprivileged `deck` user with no elevation - that is the
// passing shape this check expects to see in the field.
func checkGPUPowerField(root fs.FS, dir string) Check {
	if dir == "" {
		return Check{"gpu_power_field", StatusFail, "no GPU node to check (see gpu_sensor)"}
	}
	path := dir + "/power1_average"
	b, err := fs.ReadFile(root, path)
	if err != nil {
		// On a real filesystem, a permission problem surfaces exactly here -
		// fs.ReadFile wraps the raw EACCES from the OS - so the error is
		// passed through verbatim rather than summarized, since "who can
		// read this file" is precisely what this check exists to answer.
		return Check{"gpu_power_field", StatusFail, fmt.Sprintf(
			"%s missing or unreadable: %v - GPU power would silently read 0 W forever instead of being absent",
			path, err)}
	}
	raw := strings.TrimSpace(string(b))
	v, perr := strconv.ParseFloat(raw, 64)
	if perr != nil {
		return Check{"gpu_power_field", StatusFail,
			fmt.Sprintf("%s is not numeric (read %q)", path, raw)}
	}
	return Check{"gpu_power_field", StatusOK,
		fmt.Sprintf("%s readable as current user: %.0f uW (%.2f W)", path, v, v/1e6)}
}

// checkGPUClock prints the ACTUAL converted clock value rather than a bare
// pass/fail, because the conversion itself is unverified: hwmon.go assumes
// freq1_input is hertz and divides by 1e6 for MHz, but nobody has read the
// raw value off real hardware under load (the findings log, "freq1_input's unit
// is UNVERIFIED"). A human reading this line is what settles it.
//
// A zero reading needs to be idle-aware, not treated as automatically
// implausible: `rigbench doctor` will almost always run on an idle machine,
// and amdgpu genuinely powers the shader clock down to 0 there (confirmed on
// Device A - the findings log - via gpu_busy_percent=0 and pp_dpm_sclk's current
// state reading "0Mhz *"). Warning on every idle run trains the operator to
// ignore the check, which defeats the point of having it. So:
//
//   - clock==0 AND the GPU is idle (device/gpu_busy_percent==0) -> ok. This
//     is expected, not a defect - but it does NOT confirm the Hz assumption,
//     which still needs a reading taken under load.
//   - clock==0 while the GPU is NOT idle -> warn. That combination is
//     genuinely suspicious.
//   - clock!=0 -> report the converted MHz and, when this is an amdgpu node,
//     sanity-check it against the real ceiling parsed from pp_dpm_sclk
//     (device/pp_dpm_sclk's highest listed state) rather than a hardcoded
//     range copied from a different machine's MangoHud log. A converted
//     value within an order of magnitude of that ceiling CONFIRMS the hertz
//     assumption; one off by ~1e6 REFUTES it (freq1_input would already be
//     in MHz, and /1e6 shrank it to noise). pp_dpm_sclk is amdgpu-specific,
//     so its absence (non-amdgpu vendor, or the file just isn't there) falls
//     back to the previous hardcoded Device-A-derived range rather than
//     failing to check anything.
//
// This check never fails the report - the unit question is exactly what is
// open, not something doctor can unilaterally resolve.
func checkGPUClock(root fs.FS, dir string) Check {
	const expectedRange = "MangoHud measured 811-2259 MHz on Device A's own GPU (the findings log); a correct reading here should be roughly that order of magnitude"
	if dir == "" {
		return Check{"gpu_clock", StatusWarn, "no GPU node to read a clock from (see gpu_sensor)"}
	}
	path := dir + "/freq1_input"
	b, err := fs.ReadFile(root, path)
	if err != nil {
		return Check{"gpu_clock", StatusWarn,
			fmt.Sprintf("%s not readable: %v - clock unit remains unverified", path, err)}
	}
	raw := strings.TrimSpace(string(b))
	hz, perr := strconv.ParseFloat(raw, 64)
	if perr != nil {
		return Check{"gpu_clock", StatusWarn,
			fmt.Sprintf("%s is not numeric (read %q) - clock unit remains unverified", path, raw)}
	}
	mhz := hz / 1e6

	if hz == 0 {
		idle, idleKnown := gpuIsIdle(root, dir)
		switch {
		case idleKnown && idle:
			return Check{"gpu_clock", StatusOK, fmt.Sprintf(
				"%s=0 -> 0.000 MHz. GPU is idle (device/gpu_busy_percent=0), so a zero clock is EXPECTED, not a "+
					"defect - amdgpu powers the shader clock down to 0 when there's nothing to do. This does NOT "+
					"confirm the Hz assumption in internal/sensors/hwmon.go: that remains UNVERIFIED and needs one "+
					"reading taken while the GPU is under load (near the DPM ceiling in Hz confirms it; near the "+
					"DPM ceiling already in MHz means the /1e6 divisor is wrong).", path)}
		case idleKnown && !idle:
			return Check{"gpu_clock", StatusWarn, fmt.Sprintf(
				"%s=0 -> 0.000 MHz while the GPU is NOT idle (device/gpu_busy_percent > 0) -- THIS LOOKS WRONG. "+
					"A busy GPU reporting a 0 Hz clock is genuinely suspicious. Check the Hz assumption in "+
					"internal/sensors/hwmon.go before trusting any clock-based figure.", path)}
		default:
			return Check{"gpu_clock", StatusWarn, fmt.Sprintf(
				"%s=0 -> 0.000 MHz, and idle state could not be determined (device/gpu_busy_percent not readable) "+
					"- a zero reading is plausible at idle but unconfirmed here. Clock unit remains unverified.", path)}
		}
	}

	if dpmMax, ok := maxDPMState(root, dir); ok && dpmMax > 0 {
		detail := fmt.Sprintf(
			"%s=%s -> %.3f MHz (assuming hertz, /1e6). Device's real DPM ceiling (device/pp_dpm_sclk) is %.0f MHz.",
			path, raw, mhz, dpmMax)
		ratio := mhz / dpmMax
		if ratio < 1 {
			ratio = 1 / ratio
		}
		if ratio <= 10 {
			return Check{"gpu_clock", StatusOK, fmt.Sprintf(
				"%s %.3f MHz is within an order of magnitude of that ceiling - CONFIRMS the hertz assumption.",
				detail, mhz)}
		}
		return Check{"gpu_clock", StatusWarn, fmt.Sprintf(
			"%s %.3f MHz is off from that ceiling by ~%.0fx -- REFUTES the hertz assumption. Check the Hz "+
				"assumption in internal/sensors/hwmon.go before trusting any clock-based figure.", detail, mhz, ratio)}
	}

	// No DPM ceiling available (non-amdgpu vendor, or pp_dpm_sclk absent) -
	// fall back to the hardcoded Device-A-derived range.
	detail := fmt.Sprintf("%s=%s -> %.3f MHz (assuming hertz, /1e6). %s", path, raw, mhz, expectedRange)
	if mhz < 100 || mhz > 10000 {
		return Check{"gpu_clock", StatusWarn,
			detail + " -- THIS LOOKS WRONG. Check the Hz assumption in internal/sensors/hwmon.go before trusting any clock-based figure."}
	}
	return Check{"gpu_clock", StatusOK, detail}
}

// gpuIsIdle reports whether the GPU was idle at read time, based on
// device/gpu_busy_percent - reached via the hwmon node's own "device"
// symlink to the underlying PCI device, the same directory
// sys/class/drm/card*/device points at. ok is false when the file could not
// be read or parsed (e.g. a vendor that doesn't expose it), meaning idle
// state is simply unknown, not "not idle".
func gpuIsIdle(root fs.FS, dir string) (idle bool, ok bool) {
	b, err := fs.ReadFile(root, dir+"/device/gpu_busy_percent")
	if err != nil {
		return false, false
	}
	v, perr := strconv.ParseFloat(strings.TrimSpace(string(b)), 64)
	if perr != nil {
		return false, false
	}
	return v == 0, true
}

// maxDPMState parses device/pp_dpm_sclk - amdgpu-specific, reached via the
// same hwmon "device" symlink as gpuIsIdle - and returns the highest MHz
// figure across all listed DPM states, e.g.:
//
//	0: 255Mhz
//	1: 0Mhz *        <- current state, marked with *
//	2: 2209Mhz
//
// That ceiling (2209 here) comes straight from the driver for this specific
// device, which is a tighter sanity bound than a hardcoded range copied from
// a different machine's MangoHud log. ok is false when the file is absent
// (non-amdgpu vendor, where pp_dpm_sclk simply doesn't exist - handled
// cleanly here, not as an error) or contains no parseable state line;
// callers must fall back to the hardcoded range in that case.
func maxDPMState(root fs.FS, dir string) (maxMHz float64, ok bool) {
	b, err := fs.ReadFile(root, dir+"/device/pp_dpm_sclk")
	if err != nil {
		return 0, false
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		_, val, found := strings.Cut(line, ":")
		if !found {
			continue
		}
		val = strings.TrimSpace(val)
		val = strings.TrimSuffix(val, "*")
		val = strings.TrimSpace(val)
		val = strings.TrimSuffix(strings.ToLower(val), "mhz")
		mhz, perr := strconv.ParseFloat(strings.TrimSpace(val), 64)
		if perr != nil {
			continue
		}
		if !ok || mhz > maxMHz {
			maxMHz = mhz
			ok = true
		}
	}
	return maxMHz, ok
}

// checkSessionMode reports gamescope-vs-desktop as a first-class platform
// discriminator, not a footnote. On SteamOS the two use different
// compositors and different frame-pacing paths, and the findings log records a
// concrete case where it mattered: a game-mode capture was hard-capped at
// 60 fps while a desktop-mode capture on the same hardware ran uncapped, so
// averaging or comparing the two would be meaningless. Desktop-mode runs are
// real and useful (Device A itself is desktop-only so far), but doctor must
// say out loud, every time, that they are not the configuration games are
// normally played in.
func checkSessionMode(session string) Check {
	switch session {
	case "gamescope":
		return Check{"session_mode", StatusOK, "game mode (gamescope) - matches normal play conditions"}
	case "unknown":
		// "unknown" specifically means platform.Detect could not confirm
		// gamescope or any known desktop compositor was running, and
		// $XDG_SESSION_TYPE was either unset or "tty" (which describes the
		// CALLING shell over SSH, not the display - see
		// platform.detectSession's doc comment). Reporting "desktop mode"
		// here would be a confident claim about something doctor cannot
		// actually observe - an honest "could not determine" beats a wrong
		// answer that looks like data.
		return Check{"session_mode", StatusWarn,
			"could not determine the session mode (no gamescope or known desktop compositor process found) - " +
				"likely probed over SSH with no graphical session attached; this is NOT a confirmed desktop-mode " +
				"reading, and figures captured here should not be assumed comparable to either game-mode or " +
				"desktop-mode figures"}
	default:
		return Check{"session_mode", StatusWarn, fmt.Sprintf(
			"desktop mode (session=%s) - this is NOT the configuration games are normally played in; "+
				"gamescope game mode uses a different compositor and frame-pacing path, so figures captured "+
				"here are not comparable to game-mode figures", session)}
	}
}

// checkPowerSource reports which power figure a run may claim, mirroring
// sensors.PowerSource's own contract: wall (true system power, always
// preferred and cross-device comparable) is ok; gpu-only or none warn rather
// than fail - an absent WALL meter still leaves a usable, if narrower,
// GPU-only efficiency figure, whereas an absent GPU sensor (see gpu_sensor /
// gpu_power_field above) leaves nothing to measure at all and must block a
// plan outright. Those are not the same kind of gap.
func checkPowerSource(ps string) Check {
	switch ps {
	case "wall":
		return Check{"power_source", StatusOK, "wall (true system power - comparable across devices)"}
	case "gpu-only":
		return Check{"power_source", StatusWarn,
			"gpu-only (no wall meter configured - efficiency figures are usable but NOT comparable across devices; set RIGBENCH_WALL_METER_URL)"}
	default:
		return Check{"power_source", StatusWarn, "none (no power source available)"}
	}
}

// checkSteamPackaging warns rather than fails when packaging can't be
// determined - capture injection assumes native unless this says otherwise,
// so an unknown result is a gap worth flagging, not one that blocks a plan
// on its own.
func checkSteamPackaging(pkg string) Check {
	if pkg == platform.SteamUnknown {
		return Check{"steam_packaging", StatusWarn,
			"could not detect a Steam install via native PATH, flatpak, or snap - capture injection assumes native unless this is known"}
	}
	return Check{"steam_packaging", StatusOK, pkg}
}

func (r *Report) add(name string, err error, detail string) {
	if err != nil {
		r.Checks = append(r.Checks, Check{name, StatusFail, err.Error()})
		return
	}
	r.Checks = append(r.Checks, Check{name, StatusOK, detail})
}

// OK reports whether every check passed or warned. A single fail blocks a
// plan from running.
func (r Report) OK() bool {
	for _, c := range r.Checks {
		if c.Status == StatusFail {
			return false
		}
	}
	return true
}

// String renders the report for a human reading it over SSH, possibly at
// 1am: session mode up front (see checkSessionMode), one line per check, and
// an unambiguous pass/fail verdict at the end.
func (r Report) String() string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "rigbench doctor\n")
	fmt.Fprintf(&sb, "  device:   %s\n", r.Device.ID)
	fmt.Fprintf(&sb, "  platform: %s\n", r.Platform.ID)
	fmt.Fprintf(&sb, "  session:  %s\n\n", sessionLabel(r.Platform.Session))

	for _, c := range r.Checks {
		mark := "ok  "
		switch c.Status {
		case StatusWarn:
			mark = "warn"
		case StatusFail:
			mark = "FAIL"
		}
		fmt.Fprintf(&sb, "[%s] %-18s %s\n", mark, c.Name, c.Detail)
	}

	sb.WriteString("\n")
	if r.OK() {
		sb.WriteString("RESULT: ok - a plan may run\n")
	} else {
		sb.WriteString("RESULT: FAIL - fix the above before running a plan\n")
	}
	return sb.String()
}

func sessionLabel(session string) string {
	switch session {
	case "gamescope":
		return "game mode (gamescope)"
	case "unknown":
		return "unknown - could not be determined (likely probed over SSH, no graphical session attached)"
	default:
		return fmt.Sprintf("desktop mode (%s) - NOT how games are normally played", session)
	}
}

// platformDetail renders the operator-facing platform line.
//
// The OS version, build and update track are appended ONLY when known. An
// empty "branch=" would read as a real answer ("no branch") rather than as
// "unknown", and this project's whole point is that a stated fact is a
// measured one. They are printed because provenance that is collected but
// never shown does not get checked: steamos_version was captured for months
// while this line omitted it, and the missing update track went unnoticed
// until an operator asked.
func platformDetail(p platform.Info) string {
	s := fmt.Sprintf("%s kernel=%s steam=%s session=%s",
		p.OS, p.Kernel, p.SteamPackaging, p.Session)
	for _, kv := range []struct{ k, v string }{
		{"os_version", p.SteamOSVersion},
		{"os_build", p.SteamOSBuildID},
		{"branch", p.SteamOSBranch},
		{"mesa", p.MesaVersion},
	} {
		if kv.v != "" {
			s += " " + kv.k + "=" + kv.v
		}
	}
	return s + " id=" + p.ID
}
