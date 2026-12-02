package uiserver

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The command is built as a pure function so the exact remote invocation is
// pinned by a test rather than discovered on hardware.
func TestSSHBuildsADetachedGamerunCommand(t *testing.T) {
	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	cmd, runID, statusFile := s.buildLaunch(LaunchRequest{
		Device: "steammachine", Game: "alien-isolation", Ladder: "plans/alien-1440p.yaml",
	}, 1785785553)

	if !strings.Contains(cmd, "systemd-run --user") {
		t.Fatal("launch is not detached; a run started over SSH dies when the connection closes (the findings log: nohup was not enough, systemd-run --user was required)")
	}
	if !strings.Contains(cmd, "--status-file") {
		t.Fatal("launch does not pass --status-file; without it the console cannot follow the run at all")
	}
	if !strings.Contains(cmd, "--recipes") || !strings.Contains(cmd, "--routes") {
		t.Fatal("launch does not pass --recipes/--routes; the remote working directory would then decide which recipe runs")
	}
	if !strings.Contains(cmd, runID) {
		t.Fatalf("run id %q does not appear in the command; the caller could not correlate the run", runID)
	}
	if !strings.Contains(cmd, statusFile) {
		t.Fatalf("status file %q does not appear in the command", statusFile)
	}
	if strings.Contains(cmd, "tail -f") {
		t.Fatal("never tail the status file: temp+rename replaces the inode, so tail follows the deleted file forever")
	}
}

// The spec requires one multiplexed connection so no handshake happens on the
// device mid-capture. Without ControlPersist every poll is a fresh TCP+auth
// round trip against the machine being measured.
func TestSSHUsesOneMultiplexedConnection(t *testing.T) {
	s := NewSSH("steammachine", "/bin/rigbench", "/work")
	opts := strings.Join(s.sshOpts(), " ")
	for _, want := range []string{"ControlMaster=auto", "ControlPath=", "ControlPersist="} {
		if !strings.Contains(opts, want) {
			t.Fatalf("ssh options %q missing %q - each poll would open a new connection to the device under test", opts, want)
		}
	}
}

func TestSSHRunIDIsStableAndGameScoped(t *testing.T) {
	s := NewSSH("h", "/bin/rigbench", "/work")
	_, id1, _ := s.buildLaunch(LaunchRequest{Game: "alien-isolation"}, 42)
	_, id2, _ := s.buildLaunch(LaunchRequest{Game: "alien-isolation"}, 42)
	if id1 != id2 {
		t.Fatalf("same inputs produced %q and %q; the id must be deterministic", id1, id2)
	}
	if !strings.Contains(id1, "alien-isolation") {
		t.Fatalf("run id %q does not name the game; an operator reading a status path cannot tell what ran", id1)
	}
}

// shellQuote is the only thing standing between an untrusted value and the
// REMOTE shell that ssh hands its command argument to for re-parsing (Go's
// own argv quoting for the local ssh process protects none of that second
// parse). A substring check for "; rm -rf /" would be the wrong test here -
// that text is EXPECTED to appear in the quoted command verbatim, inertly,
// inside single quotes. The only ground truth that matters is what a POSIX
// shell actually does with the quoted string, so this feeds shellQuote's
// output through a real (local, no device/network involved) shell and checks
// two things per payload: the bytes round-trip identically, AND the shell
// parses the quoted text as exactly ONE word. Stdout equality alone can't
// tell "one argument" apart from "several arguments that happen to
// concatenate back to the same bytes" (e.g. an injected extra word that
// prints nothing) - `set --` followed by `$#` is a direct word count.
func TestShellQuoteRoundTripsThroughAShell(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("no local sh available to verify remote-shell quoting semantics")
	}
	for _, payload := range []string{
		"alien-isolation",
		"alien-isolation'; rm -rf /; echo pwned #",
		`double"quote`,
		"back`tick`injection",
		"dollar$(whoami)paren",
		"trailing'",
		"'leading",
		"embedded\nnewline",
		`back\slash\payload`,
		"non-utf8-\xff\xfe-bytes",
	} {
		quoted := shellQuote(payload)

		out, err := exec.Command("sh", "-c", "printf '%s' "+quoted).Output()
		if err != nil {
			t.Fatalf("sh -c failed for payload %q (quoted: %q): %v", payload, quoted, err)
		}
		if string(out) != payload {
			t.Fatalf("shellQuote(%q) = %q did not round-trip through a shell; got %q back", payload, quoted, out)
		}

		countOut, err := exec.Command("sh", "-c", `set -- `+quoted+`; printf '%d' "$#"`).Output()
		if err != nil {
			t.Fatalf("sh -c (word count) failed for payload %q (quoted: %q): %v", payload, quoted, err)
		}
		if string(countOut) != "1" {
			t.Fatalf("shellQuote(%q) produced %s shell word(s), want exactly 1 (quoted: %q)", payload, countOut, quoted)
		}
	}
}

// A POSIX argv cannot contain an embedded NUL byte - it is the C string
// terminator - so there is no such thing as "safely quoting" one; the only
// correct behavior is to fail before anything reaches the remote shell
// (fail closed), never to silently truncate at the NUL and execute a
// shorter, attacker-shaped command.
func TestShellQuoteFailsClosedOnNULByte(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("no local sh available to verify remote-shell quoting semantics")
	}
	quoted := shellQuote("alien\x00isolation")
	if _, err := exec.Command("sh", "-c", "printf '%s' "+quoted).Output(); err == nil {
		t.Fatal("expected exec to fail closed on a payload containing a NUL byte, got nil error")
	}
}

// Command construction is a security boundary in its own right: buildLaunch
// must actually USE shellQuote on every request-supplied field before
// interpolating it, not just have shellQuote available - this is a white-box
// check that the game field specifically goes through it, even though
// launch.go's validateLaunchRequest is supposed to reject shell
// metacharacters upstream. This exec boundary does not rely on that upstream
// gate alone - see the CONTRACT FOR IMPLEMENTERS blocks in launch.go/events.go.
//
// Ladder is checked against shellQuote(path.Join(s.RemoteWork, req.Ladder)),
// NOT shellQuote(req.Ladder) alone: buildLaunch resolves the ladder against
// RemoteWork before quoting it (see buildLaunch's comment on why the join
// exists), so the raw request field is no longer what reaches shellQuote -
// the joined path is. A quote character surviving into req.Ladder must still
// come out correctly escaped in the FINAL, joined value.
func TestSSHBuildLaunchQuotesRequestFields(t *testing.T) {
	s := NewSSH("h", "/bin/rigbench", "/work")
	req := LaunchRequest{Game: "alien-isolation'; rm -rf /", Ladder: "plans/x'.yaml"}
	cmd, _, _ := s.buildLaunch(req, 1)
	if !strings.Contains(cmd, shellQuote(req.Game)) {
		t.Fatalf("game field was not quoted with shellQuote before being interpolated into: %s", cmd)
	}
	if !strings.Contains(cmd, shellQuote(path.Join(s.RemoteWork, req.Ladder))) {
		t.Fatalf("resolved ladder was not quoted with shellQuote before being interpolated into: %s", cmd)
	}
}

// launch.go's deviceGamePattern permits "." in a game id (e.g. "my.game" is
// a legitimate recipe id), but systemd parses the text after the LAST "." in
// a unit name as its TYPE SUFFIX and refuses a unit whose computed suffix it
// doesn't recognize. A dotted game id must not reach --unit= unsanitized.
func TestSSHUnitNameIsSystemdSafeForADottedGameID(t *testing.T) {
	s := NewSSH("h", "/bin/rigbench", "/work")
	cmd, runID, _ := s.buildLaunch(LaunchRequest{Game: "my.game", Ladder: "x.yaml"}, 7)

	if !strings.Contains(cmd, runID) {
		// runID itself (used for the status file / LaunchResult / logs) must
		// still carry the game id verbatim, dots and all - only the unit
		// name is sanitized.
		t.Fatalf("run id %q (unsanitized) does not appear in the command: %s", runID, cmd)
	}

	wantUnitFlag := "--unit=" + shellQuote("rigbench-"+sanitizeUnitName(runID))
	if !strings.Contains(cmd, wantUnitFlag) {
		t.Fatalf("expected unit flag %q in command, got: %s", wantUnitFlag, cmd)
	}
	if strings.Contains(wantUnitFlag, ".") {
		t.Fatalf("unit flag %q still contains a dot; systemd would parse it as a type suffix and refuse the unit", wantUnitFlag)
	}
}

// This is the first real-hardware bug this driver produced (2026-08-02,
// device "steammachine"): buildLaunch used to pass req.Ladder to --ladder
// VERBATIM, while --bundles/--store/--recipes/--routes/--status-file were all
// joined onto s.RemoteWork. The remote command runs via `systemd-run --user`
// (rule 1 in this type's doc comment) with no WorkingDirectory, so a relative
// ladder like "plans/alien-4k.yaml" could not resolve on the device at all -
// the run failed immediately with "open plans/alien-4k.yaml: no such file or
// directory" - and launch.go's validateLaunchRequest independently rejects an
// absolute ladder as a traversal guard, so there was no legal value a caller
// could send that would ever work. buildLaunch must resolve Ladder against
// RemoteWork exactly like every other device-side path it emits; see
// buildLaunch's own comment for why this join must never be "simplified"
// away.
func TestSSHBuildLaunchResolvesLadderAgainstRemoteWork(t *testing.T) {
	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	req := LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/alien-4k.yaml"}
	cmd, _, _ := s.buildLaunch(req, 1)

	wantFlag := "--ladder " + shellQuote("/home/deck/rigbench-work/plans/alien-4k.yaml")
	if !strings.Contains(cmd, wantFlag) {
		t.Fatalf("buildLaunch did not resolve the ladder against RemoteWork: got %s, want it to contain %q", cmd, wantFlag)
	}

	unresolvedFlag := "--ladder " + shellQuote(req.Ladder)
	if strings.Contains(cmd, unresolvedFlag) {
		t.Fatalf("buildLaunch passed the ladder verbatim, unresolved against RemoteWork - this is exactly the real-hardware failure (systemd-run --user sets no WorkingDirectory, so a relative ladder cannot open): %s", cmd)
	}
}

// Ladder is optional at the API layer (see launch.go's LaunchRequest.Ladder):
// a fixed_route recipe never uses one. buildLaunch must not paper over an
// absent ladder by forwarding an empty --ladder value - that would make the
// remote gamerun invocation indistinguishable from a request that supplied an
// actually-empty string, and would stop the remote CLI's own
// "--ladder is required" check (for a non-fixed_route recipe) from ever
// firing the way it would for an operator who typed the command by hand with
// the flag left off entirely. This must hold even now that a SUPPLIED ladder
// is resolved against RemoteWork (see
// TestSSHBuildLaunchResolvesLadderAgainstRemoteWork above) - an absent ladder
// must still produce no flag at all, not "--ladder" pointing at RemoteWork
// itself.
func TestSSHBuildLaunchOmitsLadderWhenNotSupplied(t *testing.T) {
	s := NewSSH("steammachine", "/bin/rigbench", "/work")
	cmd, _, _ := s.buildLaunch(LaunchRequest{Device: "steammachine", Game: "cyberpunk2077"}, 1)
	if strings.Contains(cmd, "--ladder") {
		t.Fatalf("buildLaunch added --ladder despite an empty request field: %s", cmd)
	}
}

// BuildID, Settings and CacheWarmed are the three fields this task adds so an
// operator can make the claims `rigbench gamerun --build-id/--settings/
// --cache-warmed` exist for. Each must reach the remote command line
// (shell-quoted where it is a string) when supplied.
func TestSSHBuildLaunchIncludesOptionalClaimsWhenSupplied(t *testing.T) {
	s := NewSSH("steammachine", "/bin/rigbench", "/work")
	req := LaunchRequest{
		Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml",
		BuildID: "5273932455", Settings: "preset=high,resolution=1440p", CacheWarmed: true,
	}
	cmd, _, _ := s.buildLaunch(req, 1)

	if !strings.Contains(cmd, "--build-id "+shellQuote(req.BuildID)) {
		t.Fatalf("build-id was not passed shell-quoted: %s", cmd)
	}
	if !strings.Contains(cmd, "--settings "+shellQuote(req.Settings)) {
		t.Fatalf("settings was not passed shell-quoted: %s", cmd)
	}
	if !strings.Contains(cmd, "--cache-warmed") {
		t.Fatalf("cache-warmed was not passed despite CacheWarmed=true: %s", cmd)
	}
}

// The CLI's own default for --cache-warmed is false, and that default is
// deliberate and correct (see the flag's own help: "it is a claim, not a
// measurement" - a cold-cache run under-reports). buildLaunch must never pass
// the flag - true or false - unless the operator affirmatively set
// CacheWarmed, which this task must not "fix" by defaulting it true or
// inferring it from anything.
func TestSSHBuildLaunchOmitsCacheWarmedFlagByDefault(t *testing.T) {
	s := NewSSH("steammachine", "/bin/rigbench", "/work")
	cmd, _, _ := s.buildLaunch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "x.yaml"}, 1)
	if strings.Contains(cmd, "--cache-warmed") {
		t.Fatalf("buildLaunch added --cache-warmed despite CacheWarmed being its zero value (false): %s", cmd)
	}
	if strings.Contains(cmd, "--build-id") {
		t.Fatalf("buildLaunch added --build-id despite an empty request field: %s", cmd)
	}
	if strings.Contains(cmd, "--settings") {
		t.Fatalf("buildLaunch added --settings despite an empty request field: %s", cmd)
	}
}

// Read's runID does not pass through validateLaunchRequest at all - it comes
// straight from the {id} URL path segment in events.go's route, unvalidated.
// A crafted id must not be able to walk statusFile's path.Join outside
// RemoteWork and turn a status poll into an arbitrary-file read on the device.
func TestSSHReadRejectsPathTraversalRunID(t *testing.T) {
	s := NewSSH("steammachine", "/bin/rigbench", "/work")
	_, err := s.Read(context.Background(), "../../etc/passwd")
	if err == nil {
		t.Fatal("expected an error for a run id containing path traversal, got nil")
	}
	if strings.Contains(err.Error(), "/work") || strings.Contains(err.Error(), "/etc/passwd") {
		t.Fatalf("error leaked a filesystem path: %q", err.Error())
	}
}

// A console started with --device-host A must refuse a request naming a
// different device B, rather than run it on A anyway - the "silently
// benchmarks the wrong thing" class of bug this file's own recipes/routes
// rule already guards against, one level up. No exec should happen at all,
// so this test needs neither a device nor a network.
func TestSSHLaunchRejectsDeviceMismatch(t *testing.T) {
	s := NewSSH("steammachine", "/bin/rigbench", "/work")
	s.runFn = func(_ context.Context, opts []string, host, remote string) ([]byte, error) {
		t.Fatal("Launch executed a remote command despite a device mismatch; it must reject before touching the device")
		return nil, nil
	}

	_, err := s.Launch(LaunchRequest{Device: "some-other-device", Game: "alien-isolation", Ladder: "x.yaml"})
	if err == nil {
		t.Fatal("expected an error when req.Device does not match the configured host, got nil")
	}
	if !strings.Contains(err.Error(), "some-other-device") || !strings.Contains(err.Error(), "steammachine") {
		t.Fatalf("error does not name both the configured host and the mismatched device: %q", err.Error())
	}
}

// This is the assertion that keeps the CONTRACT FOR IMPLEMENTERS blocks in
// launch.go/events.go true a year from now: no matter what the remote
// command prints or how it fails, Launch, Doctor, and Read must never put
// raw remote output - or any filesystem path - into the error they return,
// because that error can reach an unauthenticated loopback HTTP response
// verbatim. runFn is stubbed so this needs no device or network.
func TestSSHErrorsNeverLeakPathsOrRemoteOutput(t *testing.T) {
	const secretOutput = "leaked stdout /home/deck/rigbench-work/status-x.json and some stderr detail"
	fakeFailure := func(_ context.Context, opts []string, host, remote string) ([]byte, error) {
		return []byte(secretOutput), errors.New(secretOutput)
	}

	cases := []struct {
		name string
		run  func(s *SSH) error
	}{
		{"Launch", func(s *SSH) error {
			_, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
			return err
		}},
		{"Doctor", func(s *SSH) error {
			_, err := s.Doctor()
			return err
		}},
		{"Read", func(s *SSH) error {
			_, err := s.Read(context.Background(), "alien-isolation-1")
			return err
		}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
			s.runFn = fakeFailure

			err := tc.run(s)
			if err == nil {
				t.Fatal("expected an error")
			}
			if strings.Contains(err.Error(), "/") {
				t.Fatalf("%s error leaked a filesystem path: %q", tc.name, err.Error())
			}
			if strings.Contains(err.Error(), "leaked stdout") || strings.Contains(err.Error(), "stderr detail") {
				t.Fatalf("%s error leaked raw remote output: %q", tc.name, err.Error())
			}
		})
	}
}

// os.MkdirAll returns nil for a directory that already exists, regardless of
// its mode or owner, and follows symlinks - neither of which is sufficient
// to guarantee the ControlMaster socket's directory is private. This pins
// sshControlDir's post-MkdirAll verification: a world-writable pre-existing
// directory, and a pre-existing symlink to an attacker-controlled directory,
// must both be refused rather than silently reused.
func TestSSHControlDirRejectsUnsafeExistingDirectory(t *testing.T) {
	base := t.TempDir()
	t.Setenv("XDG_RUNTIME_DIR", "")
	// sshControlDir's fallback lives under the user's home directory
	// (~/.rigbench/ssh), not $TMPDIR - see sshControlDir's comment for why a
	// $TMPDIR-based path was the actual bug on real hardware. Setting both
	// HOME (unix, including macOS - what os.UserHomeDir actually reads) and
	// USERPROFILE (Windows) keeps this test platform-independent.
	t.Setenv("HOME", base)
	t.Setenv("USERPROFILE", base)

	dir, err := sshControlDir()
	if err != nil {
		t.Fatalf("first call: unexpected error: %v", err)
	}
	fi, err := os.Lstat(dir)
	if err != nil {
		t.Fatalf("lstat %s: %v", dir, err)
	}
	if fi.Mode().Perm() != 0o700 {
		t.Fatalf("freshly created control dir has mode %o, want 0700", fi.Mode().Perm())
	}

	// Simulate a local user who pre-created the same path as a
	// world-writable directory before this process's first run.
	if err := os.Chmod(dir, 0o777); err != nil {
		t.Fatalf("chmod %s: %v", dir, err)
	}
	if _, err := sshControlDir(); err == nil {
		t.Fatal("expected an error for a world-writable pre-existing control dir; os.MkdirAll alone would have returned nil")
	}

	// Simulate the same path being a symlink into an attacker-controlled
	// directory. Restore+remove first so the world-writable dir above
	// doesn't block RemoveAll.
	_ = os.Chmod(dir, 0o700)
	if err := os.RemoveAll(dir); err != nil {
		t.Fatalf("removing %s: %v", dir, err)
	}
	evil := filepath.Join(base, "evil")
	if err := os.Mkdir(evil, 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", evil, err)
	}
	if err := os.Symlink(evil, dir); err != nil {
		t.Fatalf("symlink %s -> %s: %v", dir, evil, err)
	}
	if _, err := sshControlDir(); err == nil {
		t.Fatal("expected an error for a control dir that is a symlink; os.MkdirAll follows symlinks silently")
	}
}

// This is the regression test for the very first real-hardware failure of
// the console: the OLD ControlPath was built as
// filepath.Join(dir, fmt.Sprintf("rigbench-ssh-%s.sock", host)), which
// embedded the host alias directly. Against a real device
// ("steammachine.lan.example.com" is representative of a real mDNS/LAN
// alias, not a contrived worst case) combined with macOS's long
// $TMPDIR-per-uid fallback dir, that produced a 96-byte path BEFORE ssh
// appended its own random ControlMaster suffix (17 more bytes on hardware,
// e.g. ".p8lttpCskhb6sNRe") - blowing past unix_listener's 104-byte sun_path
// limit and failing every single ssh call (see sshControlDir's comment for
// the full trace and exact failing path). NewSSH now builds the filename
// from ssh's own "%C" token instead (a hash ssh computes and expands itself
// at connect time), so the host alias's length can never reach sun_path
// again - this test pins that property rather than trusting it stays true.
//
// XDG_RUNTIME_DIR is used here (rather than HOME) because sshControlDir
// returns it verbatim with no filesystem access at all - see sshControlDir -
// which lets this test pin a deterministic, realistic control-dir length
// (representative of a real ~/.rigbench/ssh under a normal short home
// directory) without depending on how long $TMPDIR or the test runner's own
// $HOME happen to be on whatever machine runs the suite. An accidentally
// long BASE path was exactly the other half of the real failure, and this
// test has no need to re-risk tripping over that same flakiness.
func TestSSHControlPathLeavesRoomForSSHsSocketSuffix(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", "/Users/consoleoperator/.rigbench/ssh")

	s := NewSSH("steammachine.lan.example.com", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	if s.ctlErr != nil {
		t.Fatalf("NewSSH: unexpected ctlErr: %v", s.ctlErr)
	}

	const sunPathLimit = 104     // unix_listener's sockaddr_un.sun_path capacity
	const sshSuffixHeadroom = 20 // hardware-observed ControlMaster suffix was 17 bytes (".p8lttpCskhb6sNRe"); 20 leaves a margin
	if got := len(s.ctlPath); got+sshSuffixHeadroom > sunPathLimit {
		t.Fatalf("ControlPath %q is %d bytes long, leaving only %d bytes before the %d-byte sun_path limit - want at least %d bytes of headroom for ssh's own random suffix", s.ctlPath, got, sunPathLimit-got, sunPathLimit, sshSuffixHeadroom)
	}
	if strings.Contains(s.ctlPath, "steammachine") {
		t.Fatalf("ControlPath %q still embeds the host alias; %%C was meant to replace exactly that", s.ctlPath)
	}
}

// The SSH driver is the implementation the StatusSource contract's ctx
// obligation is actually written for: it must hand the caller's context to the
// thing it blocks on (exec.CommandContext), not swallow it. runFn is stubbed,
// so this needs no device or network - it proves the value travels, and
// runOverSSH's use of exec.CommandContext (rather than exec.Command) is what
// turns that into a killed ssh process.
func TestSSHReadPassesItsContextToTheCommand(t *testing.T) {
	s := NewSSH("steammachine", "/bin/rigbench", "/work")

	type ctxKey struct{}
	want := context.WithValue(context.Background(), ctxKey{}, "from-the-request")

	var got context.Context
	s.runFn = func(ctx context.Context, _ []string, _, _ string) ([]byte, error) {
		got = ctx
		return []byte(`{"run_id":"alien-isolation-1","phase":"running"}`), nil
	}

	if _, err := s.Read(want, "alien-isolation-1"); err != nil {
		t.Fatalf("Read: %v", err)
	}
	if got == nil || got.Value(ctxKey{}) != "from-the-request" {
		t.Fatal("Read did not pass its caller's context down to the command; a client that disconnects would leave an ssh running against the device under test")
	}
}

// Launch and Doctor have no client context to inherit, so they must supply a
// BOUNDED one rather than context.Background() - an ssh that hangs against an
// unreachable device would otherwise wedge a request forever.
func TestSSHLaunchAndDoctorUseABoundedContext(t *testing.T) {
	for _, tc := range []struct {
		name string
		call func(s *SSH)
	}{
		{"Launch", func(s *SSH) {
			_, _ = s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
		}},
		{"Doctor", func(s *SSH) { _, _ = s.Doctor() }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := NewSSH("steammachine", "/bin/rigbench", "/work")
			var deadline time.Time
			var ok bool
			s.runFn = func(ctx context.Context, _ []string, _, _ string) ([]byte, error) {
				deadline, ok = ctx.Deadline()
				return []byte(`{"ok":true}`), nil
			}
			tc.call(s)
			if !ok {
				t.Fatal("the context had no deadline; a hung ssh would never be given up on")
			}
			if until := time.Until(deadline); until <= 0 || until > sshCommandTimeout {
				t.Fatalf("deadline is %v away, want (0, %v]", until, sshCommandTimeout)
			}
		})
	}
}

// --- Device-side preflight (the 2026-08-05 box-collision guard) ---
//
// See SSH's doc comment (the "fifth rule") for the incident these tests
// exist for: two sessions ran alien-isolation on the same Steam Machine at
// once, six sealed bundles were discarded, and it was the SECOND such
// collision in three days. These tests pin that Launch now refuses in both
// of the situations that incident review identified, using the injected
// runFn seam - no device or network involved.

// preflightFakeRun builds an s.runFn that answers all three remote round
// trips a preflighted Launch can make: the active-run check
// (activeGamerunUnitsCmd, matched by exact text since it takes no
// interpolated argument), the claim-file check (matched by the well-known
// claim file name, which is the one stable substring every real
// claimCheckCmd contains), and - for anything else - the actual `systemd-run`
// launch itself, which succeeds with a minimal response. This mirrors real
// device behavior: a fresh box (no active run, no claim file) reaches the
// "anything else" branch and launches successfully.
func preflightFakeRun(activeRunOutput, claimOutput string) sshRunFunc {
	return func(_ context.Context, _ []string, _, remote string) ([]byte, error) {
		switch {
		case remote == activeGamerunUnitsCmd:
			return []byte(activeRunOutput), nil
		case strings.Contains(remote, boxClaimFileName):
			return []byte(claimOutput), nil
		default:
			return []byte(`{"ok":true}`), nil
		}
	}
}

// This is the FIRST of the two signals in the incident: a rigbench run is
// already active on the device, no matter what unit it was launched under -
// see activeGamerunUnitsCmd's comment for why this greps ExecStart rather
// than trusting the unit's name (units named "sffix", "alien-proof", etc. are
// exactly the case a name-based check would miss).
func TestSSHLaunchRefusesWhenARunUnitIsActive(t *testing.T) {
	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	s.runFn = preflightFakeRun("sffix.service\n", claimAbsentSentinel+"\n")

	_, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
	if err == nil {
		t.Fatal("expected Launch to refuse while a rigbench run is already active, got nil error")
	}
	if !strings.Contains(err.Error(), "already appears to be running") {
		t.Fatalf("error does not read as an active-run refusal: %q", err.Error())
	}
	// The unit name is raw remote stdout (see activeGamerunUnitsCmd's
	// comment) - the CONTRACT FOR IMPLEMENTERS block in launch.go forbids
	// returning that verbatim, even though it looks like an innocuous unit
	// name here.
	if strings.Contains(err.Error(), "sffix") {
		t.Fatalf("error leaked the raw unit name from systemctl's output: %q", err.Error())
	}
}

// This is the SECOND, and more important, signal: ~/rigbench-work/
// BOX-CLAIM.txt exists. This is the exact file the incident's own
// operator-console session never read - reading it here is what turns "a
// file nobody reads" into an enforced check. Its first meaningful line must
// reach the operator (sanitized), so they see WHO holds the box, not just
// that it is held.
func TestSSHLaunchRefusesWhenClaimFileIsPresentAndSurfacesHolderLine(t *testing.T) {
	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	claimBody := claimPresentSentinel + "\nheld by session-b since 15:00, running alien-isolation\n"
	s.runFn = preflightFakeRun("", claimBody)

	_, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
	if err == nil {
		t.Fatal("expected Launch to refuse while BOX-CLAIM.txt is present, got nil error")
	}
	if !strings.Contains(err.Error(), boxClaimFileName) {
		t.Fatalf("error does not name %s at all: %q", boxClaimFileName, err.Error())
	}
	if !strings.Contains(err.Error(), "held by session-b since 15:00") {
		t.Fatalf("error does not surface the claim file's holder line: %q", err.Error())
	}
	// RemoteWork itself must never reach the response - see the CONTRACT FOR
	// IMPLEMENTERS block in launch.go ("no absolute filesystem path, local or
	// remote").
	if strings.Contains(err.Error(), s.RemoteWork) {
		t.Fatalf("error leaked the device's absolute RemoteWork path: %q", err.Error())
	}
}

// The baseline case: neither signal fires, so Launch must proceed exactly as
// it did before this guard existed, all the way through to a successful
// LaunchResult.
func TestSSHLaunchProceedsWhenDeviceIsFree(t *testing.T) {
	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	s.runFn = preflightFakeRun("", claimAbsentSentinel+"\n")

	res, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
	if err != nil {
		t.Fatalf("Launch: unexpected error on a free device: %v", err)
	}
	if res.RunID == "" {
		t.Fatal("Launch succeeded but returned no run id")
	}
}

// Both preflight sub-checks are documented as failing CLOSED on their own
// transport error (an ssh/exec failure answering the question at all) rather
// than treating "could not tell" as "must be free" - see
// preflightDeviceIsFree's comment. This pins that for both checks
// independently: a transport failure on EITHER one refuses the launch, and
// the real remote failure text is not leaked into the returned error.
func TestSSHLaunchFailsClosedWhenPreflightCannotBeAnswered(t *testing.T) {
	const secretOutput = "permission denied talking to /run/user/1000/bus"

	cases := []struct {
		name  string
		runFn sshRunFunc
	}{
		{"active-run check errors", func(_ context.Context, _ []string, _, remote string) ([]byte, error) {
			if remote == activeGamerunUnitsCmd {
				return []byte(secretOutput), errors.New(secretOutput)
			}
			// Unreached in this subtest: the active-run check errors first,
			// so Launch must never get as far as the claim-file check or the
			// actual launch command. An empty, non-erroring stand-in is used
			// rather than the generic "{"ok":true}" success text elsewhere in
			// this file, so a bug that skipped straight past the (erroring)
			// active-run check would not be masked by that text happening to
			// look like "no active run, no claim" on every other path.
			return nil, nil
		}},
		{"claim-file check errors", func(_ context.Context, _ []string, _, remote string) ([]byte, error) {
			if strings.Contains(remote, boxClaimFileName) {
				return []byte(secretOutput), errors.New(secretOutput)
			}
			if remote == activeGamerunUnitsCmd {
				// The active-run check must report a clean/free result here,
				// so this subtest actually exercises the CLAIM check's own
				// error path rather than failing one step earlier.
				return []byte(""), nil
			}
			return []byte(`{"ok":true}`), nil
		}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
			s.runFn = tc.runFn

			_, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
			if err == nil {
				t.Fatal("expected Launch to refuse when a preflight check itself cannot be answered, got nil error")
			}
			if strings.Contains(err.Error(), secretOutput) {
				t.Fatalf("error leaked raw remote output: %q", err.Error())
			}
		})
	}
}

// --- activeGamerunUnitsCmd, exercised through a REAL shell ---
//
// Every test above this point substitutes s.runFn, which replaces the WHOLE
// remote round trip - it pins the Go-level contract (what preflightNoActiveRun
// does with a given stdout string), but it can never catch a bug that lives
// IN THE SHELL TEXT ITSELF, because the actual command string is never
// handed to a shell at all. That is exactly where the review-round-1 defect
// lived: a broken `systemctl --user` produced err==nil, out=="" through a
// real shell, indistinguishable from a genuinely free device - no amount of
// runFn-substitution testing could have found that, only running the real
// command string through a real shell against a stand-in systemctl could.
// These tests do that, directly, with no SSH.Launch/s.runFn involved at all.

// writeFakeSystemctl drops an executable stand-in for `systemctl` at
// <dir>/systemctl, so a test can put dir first on PATH and have
// activeGamerunUnitsCmd's "systemctl" calls resolve to script instead of the
// real thing (which may not even exist on this machine - these tests run on
// a macOS controller, not the Linux device this command is meant for).
func writeFakeSystemctl(t *testing.T, dir, script string) {
	t.Helper()
	p := filepath.Join(dir, "systemctl")
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatalf("writing fake systemctl at %s: %v", p, err)
	}
}

// runActiveGamerunUnitsCmdUnderShell runs the ACTUAL activeGamerunUnitsCmd
// string via `<shell> -c`, with dir prepended to PATH so the fake systemctl
// script is what it finds. This is deliberately NOT s.run/s.runFn - it is the
// real command text going through a real shell, which is the only thing that
// can pin shell-level semantics (exit codes, pipe/loop/if behavior).
func runActiveGamerunUnitsCmdUnderShell(t *testing.T, shell, dir string) (stdout string, err error) {
	t.Helper()
	cmd := exec.Command(shell, "-c", activeGamerunUnitsCmd)
	cmd.Env = append(os.Environ(), "PATH="+dir+":"+os.Getenv("PATH"))
	out, runErr := cmd.Output()
	return string(out), runErr
}

// fakeSystemctlFreeDevice enumerates two running units, NEITHER of which is
// a gamerun invocation - and, critically, ExecStart for the LAST-enumerated
// unit ("zzz-last-unit.service") also does not match, which is exactly the
// shape that exposed the original (pre-"|| true") last-unit exit-code bug.
const fakeSystemctlFreeDevice = `#!/bin/sh
if [ "$1" = "--user" ] && [ "$2" = "list-units" ]; then
	echo "other-thing.service loaded active running Other Unit"
	echo "zzz-last-unit.service loaded active running Last Unit"
	exit 0
fi
if [ "$1" = "--user" ] && [ "$2" = "show" ]; then
	echo 'ExecStart={ path=/usr/bin/some-other-daemon ; argv[]=/usr/bin/some-other-daemon ; }'
	exit 0
fi
exit 1
`

// fakeSystemctlBusyDevice is a device with one gamerun run active under a
// unit named "sffix" - an arbitrary name, on purpose, matching the task's own
// example of a unit that reveals nothing by its name alone - listed ALONGSIDE
// an unrelated unit, so a match has to survive being found via ExecStart
// while other units are present too.
const fakeSystemctlBusyDevice = `#!/bin/sh
if [ "$1" = "--user" ] && [ "$2" = "list-units" ]; then
	echo "sffix.service loaded active running Some Unit"
	echo "other-thing.service loaded active running Other Unit"
	exit 0
fi
if [ "$1" = "--user" ] && [ "$2" = "show" ]; then
	case "$3" in
	sffix.service)
		echo 'ExecStart={ argv[]=/home/deck/rigbench-work/rigbench gamerun --game alien-isolation ; }'
		;;
	other-thing.service)
		echo 'ExecStart={ path=/usr/bin/some-other-daemon ; argv[]=/usr/bin/some-other-daemon ; }'
		;;
	esac
	exit 0
fi
exit 1
`

// fakeSystemctlBrokenBus is the reviewer's exact repro: `systemctl --user`
// failing to reach the user's session bus, printing to stderr and exiting
// non-zero on the VERY FIRST call (list-units), before any per-unit `show`
// would ever run.
const fakeSystemctlBrokenBus = `#!/bin/sh
echo "Failed to connect to bus: No such file or directory" >&2
exit 1
`

func TestActiveGamerunUnitsCmdUnderARealShell(t *testing.T) {
	shells := []string{"sh", "bash"}

	cases := []struct {
		name       string
		fakeScript string
		checkOut   func(t *testing.T, out string)
	}{
		{
			name:       "free device: no output, proceed",
			fakeScript: fakeSystemctlFreeDevice,
			checkOut: func(t *testing.T, out string) {
				if trimmed := strings.TrimSpace(out); trimmed != "" {
					t.Fatalf("expected empty stdout for a free device, got %q", trimmed)
				}
			},
		},
		{
			name:       "busy device: unit whose ExecStart names gamerun, refuse",
			fakeScript: fakeSystemctlBusyDevice,
			checkOut: func(t *testing.T, out string) {
				trimmed := strings.TrimSpace(out)
				if trimmed != "sffix.service" {
					t.Fatalf("expected stdout to name exactly the matching unit %q, got %q", "sffix.service", trimmed)
				}
			},
		},
		{
			name:       "broken systemctl (bus unreachable): refuse, do not silently report free",
			fakeScript: fakeSystemctlBrokenBus,
			checkOut: func(t *testing.T, out string) {
				// This is the review-round-1 regression test: the ORIGINAL
				// shape produced an EMPTY stdout here - byte-for-byte
				// indistinguishable from the free-device case above - which
				// is precisely what let Launch proceed onto a device whose
				// busy/free state could not actually be determined.
				trimmed := strings.TrimSpace(out)
				if trimmed == "" {
					t.Fatal("stdout is empty for a broken systemctl - indistinguishable from a free device; this is the exact fail-open regression, enumFailedSentinel must be emitted instead")
				}
				if trimmed != enumFailedSentinel {
					t.Fatalf("expected exactly the enumeration-failure sentinel %q, got %q", enumFailedSentinel, trimmed)
				}
			},
		},
	}

	for _, shell := range shells {
		t.Run(shell, func(t *testing.T) {
			if _, err := exec.LookPath(shell); err != nil {
				t.Skipf("no local %s available to verify shell semantics", shell)
			}
			for _, tc := range cases {
				t.Run(tc.name, func(t *testing.T) {
					dir := t.TempDir()
					writeFakeSystemctl(t, dir, tc.fakeScript)

					out, err := runActiveGamerunUnitsCmdUnderShell(t, shell, dir)
					if err != nil {
						t.Fatalf("activeGamerunUnitsCmd exited with an error under %s: %v (stdout: %q)", shell, err, out)
					}
					tc.checkOut(t, out)
				})
			}
		})
	}
}

// A hostile or merely malformed BOX-CLAIM.txt must not be able to corrupt the
// HTTP response Launch's error becomes, nor a log line derived from it. This
// exercises sanitizeClaimExcerpt directly against exactly the shapes called
// out in the task: embedded control characters, embedded newlines (to
// smuggle more than "one short line"), and a very long line (to smuggle an
// unbounded response/log line).
func TestSanitizeClaimExcerptNeutralizesHostileContent(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{
			name: "control characters and an ANSI escape",
			raw:  "held by session-b\x00\x07\x1b[31;1mDANGER\x1b[0m",
		},
		{
			name: "embedded newlines trying to smuggle extra lines",
			raw:  "line one\nline two\nline three",
		},
		{
			name: "a very long line with no newline at all",
			raw:  strings.Repeat("A", 100_000),
		},
		{
			name: "leading blank lines before the real content",
			raw:  "\n   \n\t\nheld by session-b",
		},
		{
			name: "CRLF-terminated first line",
			raw:  "held by session-b\r\nignored second line",
		},
		{
			name: "non-UTF8 bytes on the meaningful line",
			raw:  "held by session-b \xff\xfe garbage",
		},
		{
			name: "a separator banner ahead of non-UTF8 content",
			raw:  "=====\n\xff\xfe\x80\x81 held by session-b",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := sanitizeClaimExcerpt(tc.raw)

			// "at most one short line": the excerpt itself must never
			// contain a raw newline or raw control byte - %q escapes every
			// one of them into a printable, two-character sequence instead.
			for _, r := range got {
				if r == '\n' || r == '\r' || (r < 0x20 && r != 0) {
					t.Fatalf("sanitized excerpt still contains a raw control/newline byte %q: got %q", r, got)
				}
			}
			// Bounded length: %q of maxClaimExcerptRunes runes, each of
			// which can expand to at most a handful of escaped characters
			// (\xNN, \a, \t, ...), plus two quote characters. A generous,
			// fixed ceiling here is the point - "cannot corrupt... a very
			// long [value]" means bounded, not "exactly N".
			const generousCeiling = maxClaimExcerptRunes*8 + 16
			if len(got) > generousCeiling {
				t.Fatalf("sanitized excerpt is %d bytes long, want <= %d - a hostile claim file must not produce an unbounded excerpt", len(got), generousCeiling)
			}
		})
	}
}

// realBoxClaimFixture is BOX-CLAIM.txt's exact content from the production
// incident this fix addresses (2026-08-05, device "steammachine"): before
// this fix, firstMeaningfulLine treated the leading "====================..."
// banner as the holder line, so the operator-facing error attributed the
// claim to a wall of "=" characters instead of to the session that actually
// wrote the file. This is the literal text that was on disk, not a
// paraphrase - see this file's own header banner shape.
const realBoxClaimFixture = "=========================================================\n" +
	"BOX CLAIMED — alien-benchmark session (Claude)\n" +
	"held since 2026-08-05T20:58:35Z, still held 21:17Z\n" +
	"=========================================================\n"

// firstMeaningfulLine must skip a separator/banner line exactly as it
// already skips a blank one - both carry zero information about who holds
// the box - while still returning the FIRST real content line, never a
// later one, and never mistaking a line that merely CONTAINS separator
// characters (but also real words) for a pure banner.
func TestFirstMeaningfulLineSkipsSeparatorBannersLikeBlankLines(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "the real production claim file",
			raw:  realBoxClaimFixture,
			want: "BOX CLAIMED — alien-benchmark session (Claude)",
		},
		{
			name: "nothing but separators of different characters",
			raw:  "===\n---\n___\n***\n###\n~~~\n+++\n",
			want: "",
		},
		{
			name: "separators mixed with blank lines, content after both",
			raw:  "\n===\n\n---\n\nheld by real-session\n===\n",
			want: "held by real-session",
		},
		{
			name: "a single enormous separator line and nothing else",
			raw:  strings.Repeat("=", 100_000),
			want: "",
		},
		{
			name: "leading blank lines only, no separator, still works",
			raw:  "\n   \n\t\nheld by session-b",
			want: "held by session-b",
		},
		{
			name: "a line with separator characters AND words is not a banner",
			raw:  "=== held by session-b ===",
			want: "=== held by session-b ===",
		},
		{
			name: "a lone separator character still counts as a banner",
			raw:  "=\nheld by session-b",
			want: "held by session-b",
		},
		{
			name: "non-UTF8 bytes are not separator characters, so that line is kept",
			raw:  "=====\n\xff\xfe\x80\x81 held by session-b",
			want: "\xff\xfe\x80\x81 held by session-b",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := firstMeaningfulLine(tc.raw); got != tc.want {
				t.Fatalf("firstMeaningfulLine(%q) = %q, want %q", tc.raw, got, tc.want)
			}
		})
	}
}

// The production shape, end to end: sanitizeClaimExcerpt on the real
// BOX-CLAIM.txt content must surface the holder's words, not the "="
// banner that wraps them. This pins the exact regression - it fails against
// the pre-fix firstMeaningfulLine because that function returned the first
// "==========..." line, and %q of THAT is what actually
// reached the operator in production.
func TestSanitizeClaimExcerptOnRealClaimFileSurfacesTheHolderNotTheBanner(t *testing.T) {
	got := sanitizeClaimExcerpt(realBoxClaimFixture)
	want := fmt.Sprintf("%q", "BOX CLAIMED — alien-benchmark session (Claude)")
	if got != want {
		t.Fatalf("sanitizeClaimExcerpt(realBoxClaimFixture) = %s, want %s", got, want)
	}
}

// The caller's existing "no holder text" behavior (see preflightNoClaimFile:
// it omits the ", held by: ..." clause entirely when the excerpt is empty)
// must still trigger when a claim file is ALL separators - the file's
// existence is still refusal enough, same as today for an all-blank file.
func TestSanitizeClaimExcerptEmptyWhenClaimFileIsAllSeparators(t *testing.T) {
	if got := sanitizeClaimExcerpt("===\n---\n\n***\n"); got != "" {
		t.Fatalf("sanitizeClaimExcerpt of an all-separator file = %q, want \"\"", got)
	}
}

// End-to-end: Launch's returned error, against the real production claim
// file, must name the actual holder - not the "=" banner around it - and
// must still carry none of the constraints already pinned for the hostile
// case above (no RemoteWork path, etc).
func TestSSHLaunchSurfacesRealHolderNotSeparatorBanner(t *testing.T) {
	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	s.runFn = preflightFakeRun("", claimPresentSentinel+"\n"+realBoxClaimFixture)

	_, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
	if err == nil {
		t.Fatal("expected Launch to refuse while BOX-CLAIM.txt is present, got nil error")
	}
	msg := err.Error()
	if !strings.Contains(msg, "BOX CLAIMED — alien-benchmark session (Claude)") {
		t.Fatalf("error does not surface the real holder line: %q", msg)
	}
	if strings.Contains(msg, "=========================================================") {
		t.Fatalf("error surfaces the separator banner instead of/alongside the holder: %q", msg)
	}
	if strings.Contains(msg, s.RemoteWork) {
		t.Fatalf("error leaked the device's absolute RemoteWork path: %q", msg)
	}
}

// End-to-end companion to TestSanitizeClaimExcerptEmptyWhenClaimFileIsAllSeparators:
// an all-separator claim file must still refuse the launch (existence alone
// is the signal - see preflightNoClaimFile), but must NOT claim to know a
// holder it never actually read.
func TestSSHLaunchOmitsHolderClauseWhenClaimFileIsAllSeparators(t *testing.T) {
	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	s.runFn = preflightFakeRun("", claimPresentSentinel+"\n===\n---\n\n")

	_, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
	if err == nil {
		t.Fatal("expected Launch to refuse while BOX-CLAIM.txt is present, got nil error")
	}
	msg := err.Error()
	if !strings.Contains(msg, boxClaimFileName) {
		t.Fatalf("error does not name %s at all: %q", boxClaimFileName, msg)
	}
	if strings.Contains(msg, "held by:") {
		t.Fatalf("error claims a holder it never read from an all-separator claim file: %q", msg)
	}
}

// The same hostile shapes, exercised end-to-end through Launch, so the
// guarantee holds for the actual sink (the error text an unauthenticated
// loopback caller receives), not just the helper function in isolation.
func TestSSHLaunchRefusalIsSafeAgainstAHostileClaimFile(t *testing.T) {
	hostile := claimPresentSentinel + "\n" +
		"held by session-b\x00\x1b[31mDANGER\x1b[0m: " + strings.Repeat("X", 50_000) + "\nsecond line should not appear"

	s := NewSSH("steammachine", "/home/deck/rigbench-work/rigbench", "/home/deck/rigbench-work")
	s.runFn = preflightFakeRun("", hostile)

	_, err := s.Launch(LaunchRequest{Device: "steammachine", Game: "alien-isolation", Ladder: "plans/x.yaml"})
	if err == nil {
		t.Fatal("expected Launch to refuse for a present claim file, got nil error")
	}
	msg := err.Error()
	if strings.ContainsAny(msg, "\x00\x07") || strings.Contains(msg, "\x1b[31m") {
		t.Fatalf("error contains raw control bytes/escape sequences from the hostile claim file: %q", msg)
	}
	if strings.Contains(msg, "second line should not appear") {
		t.Fatalf("error leaked a second line from the claim file, want at most one: %q", msg)
	}
	if strings.Contains(msg, strings.Repeat("X", 50_000)) {
		t.Fatalf("error embeds the full 50,000-byte hostile line unbounded: %q", msg)
	}
	const generousCeiling = 4096
	if len(msg) > generousCeiling {
		t.Fatalf("Launch error is %d bytes long, want <= %d - a hostile claim file must not produce an unbounded HTTP error body", len(msg), generousCeiling)
	}
}
