// Package platform identifies the software stack a run happened on. A device
// has many platforms; Windows-vs-SteamOS on one box is two platform ids
// against one device id (spec §A1).
package platform

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

// Steam packaging forms. Flatpak sandboxes the game process, which changes how
// capture must be injected (spec §A7) - so it is recorded, not assumed.
const (
	SteamNative  = "native"
	SteamFlatpak = "flatpak"
	SteamSnap    = "snap"
	SteamUnknown = "unknown"
)

// Info is the software stack for one run.
//
// OS is read from the HOST's /etc/os-release, never from a MangoHud capture
// preamble. A game runs inside the Steam Runtime container on SteamOS, and
// the container's own os-release reports "Steam Runtime 3 (sniper)" - a real
// capture from Device A confirmed this (FINDINGS.md, "The MangoHud preamble
// reports the CONTAINER, not the host"). Taking OS from a capture would
// mislabel every game-derived platform record as running "Steam Runtime 3"
// instead of SteamOS.
//
// Session is a platform discriminator on par with OS, not a footnote: on
// SteamOS, game mode (gamescope) and desktop mode use different compositors
// and different frame-pacing paths, and figures from the two are not
// comparable (FINDINGS.md, "Capture conditions - DESKTOP MODE, and that
// matters more than it sounds"). It is included in the ID hash below so game
// mode and desktop mode on identical hardware/OS always produce two distinct
// platform ids.
type Info struct {
	OS     string `json:"os"`
	Kernel string `json:"kernel"`

	// Driver is NEVER assigned by Detect - grep the package and you will find
	// no writer. It is always "", and that emptiness is LOAD-BEARING: it
	// contributes a separator to computeID's canonical string, so both
	// populating it and removing it from the join change every platform id on
	// every machine at once. It is kept, empty, deliberately.
	//
	// Two different claims are pinned here, by two different kinds of test,
	// and it matters which is which. TestPopulatingDriverChangesEveryPlatformID
	// and TestRemovingDriverFromTheJoinWouldChangeEveryPlatformID pin that
	// computeID is SENSITIVE to Driver - they hash a hand-built Info directly
	// and never call Detect, so they prove nothing about whether production
	// code actually populates the field. TestDetectNeverPopulatesDriver is the
	// one that does: it drives Detect itself over a fixture and asserts Driver
	// comes back "". That is the test that actually stops someone implementing
	// driver detection unknowingly. An earlier version of this comment (and of
	// TestPopulatingDriverChangesEveryPlatformID's own comment) claimed the
	// computeID-only tests already did that; they did not - adding `p.Driver =
	// "amdgpu"` inside Detect left every test in this file green until
	// TestDetectNeverPopulatesDriver was added (2026-08-09 whole-branch
	// review, finding 1).
	Driver         string `json:"driver"`
	SteamPackaging string `json:"steam_packaging"`
	Session        string `json:"session"` // gamescope | desktop | wayland | x11 | unknown

	// Version provenance. These are DELIBERATELY excluded from computeID (see
	// its doc comment): a mesa point-release or a SteamOS update can shift
	// numbers, but folding them into the platform id would mint a brand-new
	// platform on every driver bump and shatter a device's history into
	// one-run fragments. They travel as provenance a reader can check (couchrig
	// requires them to APPROVE a measured row), NOT as identity.
	SteamOSVersion string `json:"steamos_version,omitempty"`
	MesaVersion    string `json:"mesa_version,omitempty"`
	// SteamOSBuildID is os-release's BUILD_ID (e.g. "20260807.2"). VERSION_ID
	// alone is too coarse - one SteamOS release ships many builds.
	SteamOSBuildID string `json:"steamos_build_id,omitempty"`
	// SteamOSBranch is the update track (rel | beta | preview | rc | bc). A
	// beta-track OS carries a different Mesa and different kernel patches than
	// stable, so two numbers from different tracks are not comparable. Empty
	// means unknown and is NEVER defaulted to a guess.
	SteamOSBranch string `json:"steamos_branch,omitempty"`

	// GPUDriverName / GPUDriverInfo are the Vulkan driver as vulkaninfo reports
	// it (driverName = radv, driverInfo = "Mesa 26.0.0-devel (git-...)"). They
	// are RECORD PROVENANCE, not identity: like MesaVersion they are excluded
	// from computeID, and they are deliberately NOT written to Driver above -
	// that field is hashed, and populating it would re-id every corpus
	// (TestDriverFieldsDoNotTouchThePlatformID pins this).
	GPUDriverName string `json:"gpu_driver_name,omitempty"`
	GPUDriverInfo string `json:"gpu_driver_info,omitempty"`

	ID string `json:"id"`
}

// Detect reads the platform from a filesystem root plus live process probes.
// The root FS must point at the real root - pass os.DirFS("/") in
// production; tests pass a fixture FS laid out the same way a real root is:
//
//   - OS from "etc/os-release" (never a capture's embedded preamble - see
//     the Info doc comment above).
//   - Kernel from "proc/sys/kernel/osrelease" - the exact string `uname -r`
//     prints, readable through fs.FS without shelling out.
//
// An earlier version of this function read invented filenames
// ("os-release.txt", "kernel.txt") that only ever existed because a
// collection script created them for fixtures - Detect(os.DirFS("/")) on a
// real machine has no "/os-release.txt" or "/kernel.txt", so OS and Kernel
// silently came back empty off real hardware while every fixture-based test
// kept passing (the fixtures used the same invented names). Fixed by reading
// the real paths and restructuring the fixtures to mirror a real root
// instead.
func Detect(root fs.FS) (Info, error) {
	var p Info
	if b, err := fs.ReadFile(root, "etc/os-release"); err == nil {
		p.OS = parseOSRelease(string(b))
		p.SteamOSVersion = parseOSReleaseVersion(string(b))
		// Read BUILD_ID directly, NOT via parseOSReleaseVersion: that helper
		// falls back from VERSION_ID to BUILD_ID, and the reverse fallback
		// here would report a build id on every distro that has none.
		p.SteamOSBuildID = osReleaseKey(string(b), "BUILD_ID")
	}
	if b, err := fs.ReadFile(root, "proc/sys/kernel/osrelease"); err == nil {
		p.Kernel = strings.TrimSpace(string(b))
	}
	p.SteamPackaging = detectSteamPackaging()
	p.Session = detectSession(root)
	dump := vulkaninfoDump() // one probe feeds Mesa + driver fields; empty when vulkaninfo is unavailable
	p.MesaVersion = parseMesaVersion(dump)
	p.GPUDriverName, p.GPUDriverInfo = parseDriverFields(dump)
	p.SteamOSBranch = detectSteamOSBranch() // best-effort; empty on non-SteamOS

	p.ID = computeID(p)
	return p, nil
}

// computeID hashes the canonical platform description. Session is included
// deliberately and is NOT a footnote field: on SteamOS, game mode
// (gamescope) and desktop mode are different compositors with different
// frame-pacing paths, so the same OS/kernel/driver/packaging under the two
// session types must still produce two distinct platform ids (FINDINGS.md,
// "session mode ... is a platform discriminator on par with the OS itself").
//
// EVERY element of the join below is part of the identity. Changing one,
// adding one, removing one, or reordering them shifts every platform id in
// every corpus simultaneously - and manifests record only the id, never these
// inputs, so afterwards there is no way to determine which one moved. A
// SteamOS update did exactly this on 2026-08-08: the kernel changed, the id
// moved, and a 21-run corpus read as empty.
//
// TestPlatformIDIsPinned holds this to a literal. If you intend to change the
// identity, update that constant in the same commit and understand that every
// existing corpus becomes unreadable under the new id.
//
// KNOWN OPEN QUESTION, recorded rather than resolved: Kernel is part of the
// identity, which sits awkwardly against the Info comment above explaining
// that SteamOSVersion and MesaVersion are excluded precisely so an update
// does not "shatter a device's history into one-run fragments" - an OS update
// bumps the kernel and does exactly that. Both positions are defensible and
// the trade-off is argued in
// docs/superpowers/specs/2026-08-09-platform-identity-guard-design.md.
func computeID(p Info) string {
	canon := strings.Join([]string{p.OS, p.Kernel, p.Driver, p.SteamPackaging, p.Session}, "\n")
	sum := sha256.Sum256([]byte(canon))
	return hex.EncodeToString(sum[:])[:16]
}

func parseOSRelease(s string) string {
	for _, line := range strings.Split(s, "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "ID="); ok {
			return strings.Trim(strings.TrimSpace(v), `"`)
		}
	}
	return ""
}

// detectSteamPackaging probes for each install form in turn. Flatpak is checked
// before native because a machine can have both.
func detectSteamPackaging() string {
	if out, err := exec.Command("flatpak", "list", "--app").Output(); err == nil &&
		strings.Contains(strings.ToLower(string(out)), "valvesoftware.steam") {
		return SteamFlatpak
	}
	if out, err := exec.Command("snap", "list").Output(); err == nil &&
		strings.Contains(strings.ToLower(string(out)), "steam") {
		return SteamSnap
	}
	if _, err := exec.LookPath("steam"); err == nil {
		return SteamNative
	}
	return SteamUnknown
}

// desktopCompositors are the "comm" values (see procComms) of known desktop
// compositors/shells. Their presence means a real graphical desktop session
// is running - as opposed to $XDG_SESSION_TYPE, which merely describes the
// type of session the CALLING shell is attached to and is "tty" for every
// SSH connection regardless of what the machine is actually displaying.
// These are matched exactly (not by prefix, unlike gamescope below) since
// none of them are known to run under a renamed/truncated comm.
var desktopCompositors = []string{
	"kwin_wayland", "kwin_x11", "plasmashell", "gnome-shell",
	"Xorg", "weston", "sway", "mutter",
}

// procComms returns the "comm" (short process name, as reported by the
// kernel) of every currently running process, read straight from
// proc/[pid]/comm through root rather than by shelling out to pgrep/ps.
// That makes this testable with fstest.MapFS (pgrep isn't) and removes a
// dependency on procps being installed at all - a minimal or immutable image
// may not ship it.
//
// proc/ also contains plenty of non-pid entries (proc/cpuinfo,
// proc/meminfo, ...); only numeric directory names are process ids and are
// probed. A process that exits between the directory listing and the read
// of its comm file is normal, not an error, so that entry is just skipped.
func procComms(root fs.FS) []string {
	entries, err := fs.ReadDir(root, "proc")
	if err != nil {
		return nil
	}
	var comms []string
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if _, err := strconv.Atoi(e.Name()); err != nil {
			continue // not a pid directory, e.g. proc/cpuinfo
		}
		b, err := fs.ReadFile(root, "proc/"+e.Name()+"/comm")
		if err != nil {
			continue // process exited between readdir and read - not an error
		}
		comms = append(comms, strings.TrimSpace(string(b)))
	}
	return comms
}

// detectSession determines the actual running session, independent of the
// shell it is called from.
//
// The naive approach - trust $XDG_SESSION_TYPE - is wrong over SSH: an SSH
// login sets XDG_SESSION_TYPE=tty to describe the SSH shell itself, not
// whatever the machine's display is doing. A doctor run over SSH on a
// gamescope box previously read that "tty" value and reported "desktop mode
// (tty)" - a confident claim about something it could not actually observe
// (see FINDINGS.md / the session-detection defect). Session is a platform
// discriminator on par with the OS (game mode and desktop mode use different
// compositors and produce non-comparable figures - see computeID's doc
// comment), so a wrong label here silently mislabels every run made over
// SSH.
//
// Probe order: gamescope running wins outright (it IS game mode, regardless
// of what else happens to be running); otherwise a known desktop compositor
// process means a real desktop session; otherwise fall back to
// $XDG_SESSION_TYPE ONLY when it is not "tty" (a real local session reports
// "wayland"/"x11", which is trustworthy - it is specifically "tty" that means
// "this describes the calling shell, not the display"); otherwise "unknown".
// "unknown" is a deliberate, honest terminus - see doctor.checkSessionMode -
// never silently promoted to "desktop".
//
// The gamescope check matches by PREFIX, not equality: on a real Steam
// Machine in game mode, the compositor's comm is "gamescope-wl", not plain
// "gamescope" - argv[0] is "gamescope" but the kernel-reported comm differs,
// and pgrep -x (which matches comm exactly) never fired, silently reporting
// every game-mode run as session=unknown. Prefix matching catches
// "gamescope-wl", plain "gamescope", and whatever Valve renames the variant
// to next. It also has to be prefix (not equality) because proc/[pid]/comm
// is truncated by the kernel to 15 bytes (TASK_COMM_LEN-1): an exact match
// against a longer known name could never succeed even if the process really
// is running.
func detectSession(root fs.FS) string {
	comms := procComms(root)
	for _, c := range comms {
		if strings.HasPrefix(c, "gamescope") {
			return "gamescope"
		}
	}
	for _, c := range comms {
		for _, comp := range desktopCompositors {
			if c == comp {
				return "desktop"
			}
		}
	}
	if v := os.Getenv("XDG_SESSION_TYPE"); v != "" && v != "tty" {
		return v
	}
	return "unknown"
}
