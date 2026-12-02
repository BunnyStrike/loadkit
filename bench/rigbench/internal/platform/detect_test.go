package platform

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
)

func TestDetectReadsOSAndKernel(t *testing.T) {
	root := fstest.MapFS{
		"etc/os-release":            &fstest.MapFile{Data: []byte("ID=steamos\nVERSION_ID=\"3.5\"\nPRETTY_NAME=\"SteamOS 3.5\"\n")},
		"proc/sys/kernel/osrelease": &fstest.MapFile{Data: []byte("6.5.0-valve\n")},
	}
	p, err := Detect(root)
	if err != nil {
		t.Fatal(err)
	}
	if p.OS != "steamos" {
		t.Errorf("OS = %q, want steamos", p.OS)
	}
	if p.Kernel != "6.5.0-valve" {
		t.Errorf("Kernel = %q", p.Kernel)
	}
	if p.ID == "" {
		t.Error("ID empty")
	}
}

// The same hardware under two operating systems must yield two platform ids.
func TestDifferentOSYieldsDifferentPlatformID(t *testing.T) {
	linux, _ := Detect(fstest.MapFS{
		"etc/os-release":            &fstest.MapFile{Data: []byte("ID=steamos\n")},
		"proc/sys/kernel/osrelease": &fstest.MapFile{Data: []byte("6.5.0\n")},
	})
	other, _ := Detect(fstest.MapFS{
		"etc/os-release":            &fstest.MapFile{Data: []byte("ID=bazzite\n")},
		"proc/sys/kernel/osrelease": &fstest.MapFile{Data: []byte("6.9.0\n")},
	})
	if linux.ID == other.ID {
		t.Fatal("two distinct platforms produced the same id")
	}
}

// TestSessionIsAPlatformDiscriminator guards the finding in the findings log
// ("Consequence for the data model: session mode ... is a platform
// discriminator on par with the OS itself"): game mode (gamescope) and
// desktop mode on the SAME OS/kernel/driver/packaging must never collapse to
// the same platform id, because they use different compositors and
// frame-pacing paths and their figures must never be compared. Detect itself
// always live-probes the session (detectSession), so this exercises the
// actual hashing logic (computeID) directly with two Info values that differ
// only in Session.
func TestSessionIsAPlatformDiscriminator(t *testing.T) {
	desktop := Info{OS: "steamos", Kernel: "6.16.12-valve", SteamPackaging: SteamNative, Session: "wayland"}
	gameMode := desktop
	gameMode.Session = "gamescope"

	if computeID(desktop) == computeID(gameMode) {
		t.Fatal("game mode and desktop mode on identical hardware/OS produced the same platform id")
	}
}

// TestRealFixtures is the regression guard for the empty-OS/empty-kernel
// defect: it runs Detect over the committed real-root-shaped fixture the
// same way production runs it (os.DirFS(dir), no invented filenames) and
// requires OS/Kernel to be non-empty. Before the fix, Detect read
// "os-release.txt"/"kernel.txt" - filenames that existed only in the
// fixture, never on a real root - so this test passed for the wrong reason
// (the fixture matched the bug). It now fails loudly if either field comes
// back empty, which is exactly what happened silently on the real device.
func TestRealFixtures(t *testing.T) {
	dirs, _ := filepath.Glob("../../testdata/sysfs/*")
	if len(dirs) == 0 {
		t.Skip("no real fixtures committed yet - Task 11 step 1 must land first")
	}
	for _, d := range dirs {
		t.Run(filepath.Base(d), func(t *testing.T) {
			info, err := Detect(os.DirFS(d))
			if err != nil {
				t.Fatalf("Detect(%s) = %v", d, err)
			}
			if info.OS == "" {
				t.Error("OS empty on a real capture")
			}
			if info.Kernel == "" {
				t.Error("Kernel empty on a real capture")
			}
			if info.ID == "" {
				t.Error("ID empty on a real capture")
			}
		})
	}
}

// --- detectSession (defect: false "desktop mode (tty)" claim over SSH) ---

// procFS builds a minimal fstest.MapFS containing proc/[pid]/comm for each
// given comm value, plus a non-pid proc entry (proc/cpuinfo really exists on
// every Linux box) so tests also exercise that numeric-vs-not filtering.
func procFS(comms ...string) fstest.MapFS {
	m := fstest.MapFS{
		"proc/cpuinfo": &fstest.MapFile{Data: []byte("processor\t: 0\n")},
	}
	for i, c := range comms {
		m[filepath.Join("proc", strconv.Itoa(1000+i), "comm")] = &fstest.MapFile{Data: []byte(c + "\n")}
	}
	return m
}

// TestDetectSessionGamescopeWlIsDetected is the regression test for the
// actual live defect: on a real Valve Steam Machine in game mode, the
// compositor's proc/[pid]/comm is "gamescope-wl" (argv[0] is "gamescope",
// but the kernel-reported comm differs), which `pgrep -x gamescope` never
// matched - every game-mode run on that hardware was silently mislabelled
// session=unknown. This must return "gamescope".
func TestDetectSessionGamescopeWlIsDetected(t *testing.T) {
	t.Setenv("XDG_SESSION_TYPE", "tty")
	if got := detectSession(procFS("gamescope-wl")); got != "gamescope" {
		t.Errorf("detectSession() = %q, want gamescope (comm was gamescope-wl)", got)
	}
}

func TestDetectSessionPlainGamescopeIsDetected(t *testing.T) {
	t.Setenv("XDG_SESSION_TYPE", "tty")
	if got := detectSession(procFS("gamescope")); got != "gamescope" {
		t.Errorf("detectSession() = %q, want gamescope", got)
	}
}

func TestDetectSessionDesktopWhenCompositorRunning(t *testing.T) {
	t.Setenv("XDG_SESSION_TYPE", "tty")
	if got := detectSession(procFS("kwin_wayland")); got != "desktop" {
		t.Errorf("detectSession() = %q, want desktop", got)
	}
}

// TestDetectSessionSSHTTYIsUnknownNotDesktop is the regression guard for the
// original SSH defect: over SSH, XDG_SESSION_TYPE=tty describes the SSH
// shell, not the display. With no gamescope or compositor process found,
// detectSession must say "unknown" - it must NEVER return "tty" (which
// doctor would have rendered as a confident, false "desktop mode (tty)").
func TestDetectSessionSSHTTYIsUnknownNotDesktop(t *testing.T) {
	t.Setenv("XDG_SESSION_TYPE", "tty")
	if got := detectSession(procFS()); got != "unknown" {
		t.Errorf("detectSession() = %q, want unknown - XDG_SESSION_TYPE=tty over SSH must never be trusted as the session type", got)
	}
}

func TestDetectSessionUnsetEnvIsUnknown(t *testing.T) {
	t.Setenv("XDG_SESSION_TYPE", "")
	if got := detectSession(procFS()); got != "unknown" {
		t.Errorf("detectSession() = %q, want unknown when nothing is running and XDG_SESSION_TYPE is unset", got)
	}
}

// A real local session reporting "wayland"/"x11" (not "tty") is trustworthy
// even without a recognized compositor process name.
func TestDetectSessionTrustsNonTTYSessionType(t *testing.T) {
	t.Setenv("XDG_SESSION_TYPE", "wayland")
	if got := detectSession(procFS()); got != "wayland" {
		t.Errorf("detectSession() = %q, want wayland (a non-tty XDG_SESSION_TYPE) when no known compositor process is found", got)
	}
}

// Non-numeric proc/ entries (proc/cpuinfo is present in every procFS fixture
// above) must never be treated as pids and must never cause an error - a
// process exiting between directory listing and comm read is normal too.
func TestProcCommsSkipsNonPidEntries(t *testing.T) {
	got := procComms(procFS("gamescope-wl"))
	if len(got) != 1 || got[0] != "gamescope-wl" {
		t.Errorf("procComms() = %v, want exactly [gamescope-wl] (proc/cpuinfo must be skipped)", got)
	}
}

// TestGameModeAndDesktopModeYieldDifferentPlatformIDs is the end-to-end
// property this whole fix exists to protect: with everything else held
// constant, a gamescope-wl process vs. a kwin_wayland process must still
// yield different session labels and therefore different platform ids
// (computeID hashes Session in) - going through the real Detect/detectSession
// path this time, not just computeID directly.
func TestGameModeAndDesktopModeYieldDifferentPlatformIDs(t *testing.T) {
	base := fstest.MapFS{
		"etc/os-release":            &fstest.MapFile{Data: []byte("ID=steamos\n")},
		"proc/sys/kernel/osrelease": &fstest.MapFile{Data: []byte("6.5.0-valve\n")},
	}

	gameMode := fstest.MapFS{}
	for k, v := range base {
		gameMode[k] = v
	}
	gameMode["proc/28465/comm"] = &fstest.MapFile{Data: []byte("gamescope-wl\n")}

	desktopMode := fstest.MapFS{}
	for k, v := range base {
		desktopMode[k] = v
	}
	desktopMode["proc/9001/comm"] = &fstest.MapFile{Data: []byte("kwin_wayland\n")}

	g, err := Detect(gameMode)
	if err != nil {
		t.Fatal(err)
	}
	d, err := Detect(desktopMode)
	if err != nil {
		t.Fatal(err)
	}
	if g.Session != "gamescope" {
		t.Errorf("game-mode fixture Session = %q, want gamescope", g.Session)
	}
	if d.Session != "desktop" {
		t.Errorf("desktop-mode fixture Session = %q, want desktop", d.Session)
	}
	if g.ID == d.ID {
		t.Fatal("game mode and desktop mode on identical hardware/OS produced the same platform id")
	}
}

// goldenInfo is the fixed input the identity is pinned against. Its values
// are arbitrary but MUST NOT be changed: the whole point of the test below is
// that the expected id is a constant an implementer cannot silently move.
func goldenInfo() Info {
	return Info{
		OS:             "steamos",
		Kernel:         "6.5.0-valve",
		Driver:         "", // never assigned in production - see the field's doc comment
		SteamPackaging: "native",
		Session:        "gamescope",
	}
}

// TestPlatformIDIsPinned is the guard, not a characterisation test.
//
// platform_id is hashed from OS, Kernel, Driver, SteamPackaging and Session.
// Changing, adding, reordering or newly populating ANY of them shifts every
// platform id on every machine at once - and because manifests record only
// the id and never the inputs, there is no way afterwards to tell which input
// moved. That is not hypothetical: on 2026-08-08 a SteamOS update changed the
// kernel, the id moved from b4b7fd2c7514086d to 2320b54b3e8410f3, and a
// 21-run corpus answered "no runs for device ... platform ...".
//
// So the expected value here is a LITERAL. Do not replace it with a second
// call to computeID - a test that derives its expectation from the code it is
// testing pins nothing. If this test fails, the identity changed: either
// revert the change, or change it deliberately and update this constant in
// the same commit, knowing every existing corpus is now orphaned.
func TestPlatformIDIsPinned(t *testing.T) {
	const want = "f24681a394d64416"
	if got := computeID(goldenInfo()); got != want {
		t.Errorf("platform id = %q, want %q\n"+
			"the platform identity changed. Every existing corpus is now keyed "+
			"under the OLD id and will read as empty. Revert, or change it "+
			"deliberately and update this constant in the same commit.", got, want)
	}
}

// TestPopulatingDriverChangesEveryPlatformID demonstrates the specific
// landmine rather than only describing it. Info.Driver is never assigned in
// non-test code, so it is always "" - which means its emptiness is part of
// the identity, and populating it would shift every id in every corpus
// simultaneously.
//
// This test only pins that computeID is sensitive to Driver at all: it hashes
// a hand-built Info directly and never calls Detect, so it says nothing about
// whether production code actually leaves Driver empty. It is NOT what stops
// someone implementing driver detection unknowingly - a prior version of this
// comment claimed it was, and `p.Driver = "amdgpu"` inserted inside Detect
// left this test (and every other test in this file at the time) green,
// which is exactly the failure that claim should have caught (2026-08-09
// whole-branch review, finding 1). TestDetectNeverPopulatesDriver, further
// down this file, is the test that actually drives Detect and catches that
// mutation.
func TestPopulatingDriverChangesEveryPlatformID(t *testing.T) {
	empty := computeID(goldenInfo())

	populated := goldenInfo()
	populated.Driver = "mesa-24.1.0"
	if got := computeID(populated); got == empty {
		t.Fatal("populating Driver did not change the id - the field is no longer " +
			"part of the identity, which contradicts its doc comment")
	} else if got != "18f0750fb52e561e" {
		t.Errorf("populated-Driver id = %q, want 18f0750fb52e561e", got)
	}
}

// TestDetectNeverPopulatesDriver is the Detect-level half of the guard the
// comments on Info.Driver and TestPopulatingDriverChangesEveryPlatformID
// describe. Every other id-pinning test in this file (TestPlatformIDIsPinned,
// TestPopulatingDriverChangesEveryPlatformID,
// TestRemovingDriverFromTheJoinWouldChangeEveryPlatformID) builds its own
// Info by hand and calls computeID directly - none of them go through
// Detect, so none of them would notice production code writing to Driver.
// Proven, not asserted: adding `p.Driver = "amdgpu"` immediately before
// `p.ID = computeID(p)` inside Detect left every test in this file green
// before this test existed (2026-08-09 whole-branch review, finding 1). This
// test drives the real entry point instead, so it fails on exactly that
// mutation.
//
// PATH is cleared for the test: detectSteamPackaging is a LIVE probe that
// shells out to flatpak/snap/steam and is not read from the fixture root at
// all, so left alone it answers "native" on a box that happens to have
// `steam` on PATH and "unknown" everywhere else. An id literal pinned
// against a value that varies by which machine runs `go test` would not be a
// pin. With PATH empty, `flatpak`/`snap` can't be found and `exec.LookPath
// ("steam")` fails on every machine, so detectSteamPackaging deterministically
// returns SteamUnknown regardless of what happens to be installed. The
// SteamPackaging assertion below checks that outcome explicitly rather than
// assuming it, so a change to detectSteamPackaging's fallback value fails
// loudly here instead of silently invalidating the literal.
func TestDetectNeverPopulatesDriver(t *testing.T) {
	t.Setenv("PATH", "")
	root := fstest.MapFS{
		"etc/os-release":            &fstest.MapFile{Data: []byte("ID=steamos\n")},
		"proc/sys/kernel/osrelease": &fstest.MapFile{Data: []byte("6.5.0-valve\n")},
		"proc/28465/comm":           &fstest.MapFile{Data: []byte("gamescope-wl\n")},
	}
	p, err := Detect(root)
	if err != nil {
		t.Fatal(err)
	}
	if p.Driver != "" {
		t.Fatalf("Detect populated Driver = %q; Info.Driver's doc comment says Detect must never "+
			"assign it - doing so shifts every platform id on every machine at once (see computeID's "+
			"doc comment). This is the specific landmine this test exists to catch.", p.Driver)
	}
	if p.SteamPackaging != SteamUnknown {
		t.Fatalf("SteamPackaging = %q, want %q with PATH cleared - the literal id below assumes this; "+
			"see the probe-determinism note above this test", p.SteamPackaging, SteamUnknown)
	}
	if p.Session != "gamescope" {
		t.Fatalf("Session = %q, want gamescope - the fixture includes a gamescope-wl proc entry", p.Session)
	}

	// Computed independently with `printf 'steamos\n6.5.0-valve\n\nunknown\ngamescope' | shasum -a
	// 256`, cross-checked with `openssl dgst -sha256` and Python's hashlib - never derived by calling
	// computeID, for the same reason TestPlatformIDIsPinned's literal is not (see that test's doc
	// comment: a test that derives its expectation from the code it is testing pins nothing).
	const want = "9b148b32f2cb47a7"
	if p.ID != want {
		t.Errorf("Detect(fixture).ID = %q, want %q (OS=%q Kernel=%q Driver=%q SteamPackaging=%q "+
			"Session=%q)", p.ID, want, p.OS, p.Kernel, p.Driver, p.SteamPackaging, p.Session)
	}
}

// TestRemovingDriverFromTheJoinWouldChangeEveryPlatformID pins the trap that
// makes "delete the dead field" the wrong tidy-up: strings.Join still emits a
// separator for an empty element, so dropping Driver from the canonical
// string changes the hash even though the value is always "".
//
// This computes the would-be canonical string directly rather than calling
// computeID, because the whole point is what happens if computeID's element
// list were edited.
func TestRemovingDriverFromTheJoinWouldChangeEveryPlatformID(t *testing.T) {
	p := goldenInfo()
	sum := sha256.Sum256([]byte(strings.Join(
		[]string{p.OS, p.Kernel, p.SteamPackaging, p.Session}, "\n")))
	without := hex.EncodeToString(sum[:])[:16]

	if without == computeID(p) {
		t.Fatal("expected removing Driver to change the id; if this ever passes, " +
			"the join no longer includes Driver and the pinned constant is stale")
	}
	if without != "3a313589a338a2d9" {
		t.Errorf("id without Driver = %q, want 3a313589a338a2d9", without)
	}
}

// TestDetectReadsOSBuildID pins that Detect records os-release's BUILD_ID.
// VERSION_ID alone is too coarse: SteamOS 3.8.25 shipped multiple builds, and
// BUILD_ID (e.g. 20260807.2) is what distinguishes them. A reader comparing
// two numbers needs the build, not just the release.
func TestDetectReadsOSBuildID(t *testing.T) {
	root := fstest.MapFS{
		"etc/os-release": &fstest.MapFile{Data: []byte(
			"NAME=\"SteamOS\"\nID=steamos\nVERSION_ID=3.8.25\nBUILD_ID=20260807.2\n")},
		"proc/sys/kernel/osrelease": &fstest.MapFile{Data: []byte("6.18.42-valve2\n")},
	}
	p, err := Detect(root)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if p.SteamOSBuildID != "20260807.2" {
		t.Errorf("SteamOSBuildID = %q, want %q", p.SteamOSBuildID, "20260807.2")
	}
	// The coarser field must keep its existing meaning, not be replaced by it.
	if p.SteamOSVersion != "3.8.25" {
		t.Errorf("SteamOSVersion = %q, want %q", p.SteamOSVersion, "3.8.25")
	}
}

// TestDetectLeavesBuildIDEmptyWhenAbsent: an os-release with no BUILD_ID must
// yield "", never a value borrowed from VERSION_ID. parseOSReleaseVersion
// deliberately falls back from VERSION_ID to BUILD_ID; this field must NOT
// fall back the other way, or every distro without a BUILD_ID would report a
// build id it does not have.
func TestDetectLeavesBuildIDEmptyWhenAbsent(t *testing.T) {
	root := fstest.MapFS{
		"etc/os-release": &fstest.MapFile{Data: []byte(
			"NAME=\"Ubuntu\"\nID=ubuntu\nVERSION_ID=\"24.04\"\n")},
		"proc/sys/kernel/osrelease": &fstest.MapFile{Data: []byte("6.8.0-generic\n")},
	}
	p, _ := Detect(root)
	if p.SteamOSBuildID != "" {
		t.Errorf("SteamOSBuildID = %q, want \"\" when os-release carries no BUILD_ID", p.SteamOSBuildID)
	}
}

// TestOSProvenanceFieldsAreNotPartOfPlatformID is the guard that keeps the new
// provenance fields OUT of the identity, for exactly the reason SteamOSVersion
// and MesaVersion are already out: folding them in would mint a brand-new
// platform on every OS build bump or branch switch and shatter a device's
// history into one-run fragments.
//
// It asserts against the pinned literal rather than a second computeID call -
// a test that derives its expectation from the code under test pins nothing.
func TestOSProvenanceFieldsAreNotPartOfPlatformID(t *testing.T) {
	const pinned = "f24681a394d64416" // same literal as TestPlatformIDIsPinned

	withProvenance := goldenInfo()
	withProvenance.SteamOSBranch = "beta"
	withProvenance.SteamOSBuildID = "20260807.2"
	withProvenance.SteamOSVersion = "3.8.25"
	withProvenance.MesaVersion = "26.2.0-devel"

	if got := computeID(withProvenance); got != pinned {
		t.Errorf("computeID with provenance fields populated = %q, want %q\n"+
			"a provenance field leaked into the platform identity: every existing "+
			"corpus would be orphaned on the next OS build bump or branch switch.",
			got, pinned)
	}
}
