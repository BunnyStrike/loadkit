package platform

import (
	"os/exec"
	"regexp"
	"strings"
)

// parseOSReleaseVersion pulls the OS release version from an os-release file:
// VERSION_ID (e.g. SteamOS "3.6.19") preferred, BUILD_ID as fallback (rolling
// distros set BUILD_ID but not VERSION_ID). Empty when neither is present -
// never invented.
func parseOSReleaseVersion(s string) string {
	if v := osReleaseKey(s, "VERSION_ID"); v != "" {
		return v
	}
	return osReleaseKey(s, "BUILD_ID")
}

func osReleaseKey(s, key string) string {
	for _, line := range strings.Split(s, "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), key+"="); ok {
			return strings.Trim(strings.TrimSpace(v), `"`)
		}
	}
	return ""
}

// mesaRe extracts the version token after "Mesa " in a vulkaninfo/glxinfo driver
// string, e.g. "Mesa 24.1.0-arch1.1 (LLVM 17.0.6)" -> "24.1.0-arch1.1". The
// version can carry a distro suffix; keep it (it is part of the exact build a
// reader would need to reproduce the number) but stop at whitespace or "(".
var mesaRe = regexp.MustCompile(`Mesa[ ]+([0-9][^\s(]*)`)

// parseMesaVersion extracts the Mesa version from a vulkaninfo/glxinfo dump.
// Returns "" when the text names no Mesa driver (e.g. a proprietary NVIDIA
// stack) - the caller then records no mesa version rather than a wrong one.
func parseMesaVersion(dump string) string {
	if m := mesaRe.FindStringSubmatch(dump); m != nil {
		return m[1]
	}
	return ""
}

// detectMesaVersion probes the live Vulkan driver for its Mesa version. It is
// best-effort: vulkaninfo may be absent, or the GPU may not be a Mesa stack, in
// which case it returns "" and the platform simply carries no mesa version
// (honest - the version is unknown, not fabricated). Never shells out to
// anything that could block or mutate state.
func detectMesaVersion() string { return parseMesaVersion(vulkaninfoDump()) }

// vulkaninfoDump returns the first vulkaninfo output it can get: --summary is
// the fast path (a few lines incl. driverName/driverInfo); a bare vulkaninfo
// is the fallback for an older build without the flag. "" when vulkaninfo is
// absent - every parser downstream treats that as "not detected", never as a
// value.
func vulkaninfoDump() string {
	for _, args := range [][]string{{"--summary"}, {}} {
		if out, err := exec.Command("vulkaninfo", args...).Output(); err == nil && len(out) > 0 {
			return string(out)
		}
	}
	return ""
}

var (
	driverNameRe = regexp.MustCompile(`(?m)^\s*driverName\s*=\s*(.+?)\s*$`)
	driverInfoRe = regexp.MustCompile(`(?m)^\s*driverInfo\s*=\s*(.+?)\s*$`)
)

// parseDriverFields extracts vulkaninfo's driverName and driverInfo lines.
// Either is "" when its line is absent - "" means "not reported", and callers
// must keep it that way rather than substituting a guess.
func parseDriverFields(dump string) (name, info string) {
	if m := driverNameRe.FindStringSubmatch(dump); m != nil {
		name = strings.TrimSpace(m[1])
	}
	if m := driverInfoRe.FindStringSubmatch(dump); m != nil {
		info = strings.TrimSpace(m[1])
	}
	return name, info
}

// parseSteamOSBranch normalises `steamos-select-branch -c` output, which prints
// the track followed by a newline. Empty (or whitespace-only) input yields "",
// meaning "unknown" - it is never defaulted to "stable", because guessing the
// track would be a fabricated provenance claim.
func parseSteamOSBranch(out string) string { return strings.TrimSpace(out) }

// detectSteamOSBranch asks SteamOS which update track this image follows.
// Best-effort like detectMesaVersion: on a non-SteamOS machine the command is
// absent and this returns "" (unknown), never a guess.
func detectSteamOSBranch() string {
	out, err := exec.Command("steamos-select-branch", "-c").Output()
	if err != nil {
		return ""
	}
	return parseSteamOSBranch(string(out))
}
