package uiserver

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/bunnystrike/rigbench/internal/gamerun"
)

// SSH is the real Launcher and StatusSource: it drives `rigbench gamerun` on a
// device over SSH, exactly as an operator would by hand.
//
// Two hardware-learned rules are baked into buildLaunch and must not be
// "simplified" away:
//
//  1. DETACHED via `systemd-run --user`. A run started over SSH dies when the
//     connection closes - nohup/setsid were tried and were not enough
//     (the findings log). The run must outlive the request that started it.
//  2. ABSOLUTE --recipes/--routes. Without them the remote working directory
//     decides which recipe runs, which is how a run silently benchmarks the
//     wrong thing.
//
// A third rule is not about hardware but about this being an exec boundary:
// every value interpolated into the remote command line is shell-quoted (see
// shellQuote), and every error this type returns is composed fresh rather
// than built from raw stdout/stderr or a filesystem path - see the CONTRACT
// FOR IMPLEMENTERS blocks above the Launcher and StatusSource interfaces in
// launch.go and events.go. Both obligations exist independently of Task 3's
// LaunchRequest validation upstream: a runID reaching Read comes straight
// from an unvalidated URL path segment, and defence in depth means this file
// does not assume upstream validation ran at all.
//
// A fourth rule: Launch refuses to run a request whose Device does not name
// THIS driver's configured host. Nothing upstream enforces that a
// LaunchRequest's device actually matches which device a given console
// instance was started against - so without this check, a console started
// with --device-host A would accept a request naming device B and run it on
// A anyway. That is exactly the "silently benchmarks the wrong thing" class
// of bug this type's own recipes/routes rule (above) exists to prevent, just
// one level up.
//
// A fifth rule: immediately before systemd-run, Launch runs a device-side
// PREFLIGHT (preflightDeviceIsFree) and refuses to launch onto a device that
// looks busy. Read this rule in full before touching it - it exists because
// of a real, repeated incident, and the fix that closes it is easy to
// under-build:
//
// On 2026-08-05, two sessions ran alien-isolation on the same Steam Machine
// at the same time (15:00-15:09 local) - two game instances contending for
// one GPU, exactly the perturbation this project refuses to publish - and
// six sealed bundles had to be discarded as contaminated. It was the SECOND
// such collision in three days. The operator-console session in that
// incident had actually checked for contention, at 14:51, then launched at
// 15:01 anyway - ten minutes stale - and it never read
// ~/rigbench-work/BOX-CLAIM.txt, which said the box was held the entire
// time. The conclusion, agreed on afterward: "a file nobody reads is not a
// lock." Convention had already failed twice; the console owns this box's
// run surface, so the check belongs in code, not in a document someone might
// open.
//
// preflightDeviceIsFree checks two independent signals, in order:
//
//  1. Whether a rigbench run is ALREADY active on the device, matched on the
//     unit's actual ExecStart command, NOT its unit name - a unit can be
//     named anything ("sffix", "alien-proof", ...) and Description on such a
//     unit is just "<unit>.service", so name-matching would have caught
//     neither collision above. See activeGamerunUnitsCmd.
//  2. Whether ~/rigbench-work/BOX-CLAIM.txt exists - the exact file the
//     2026-08-05 session never read. This is the signal that would actually
//     have prevented that incident; reading it here is what turns the
//     written convention into an enforced one. See preflightNoClaimFile.
//
// BE HONEST ABOUT WHAT THIS IS: it is ADVISORY, NOT ATOMIC. There is no lock,
// and there cannot be one from this side alone - a race window of a few
// milliseconds (however long systemd-run itself takes to hand back and start
// the unit, plus this check's own remote round trips) remains between this
// check returning clean and the run actually starting, exactly the TOCTOU gap
// in any check-then-act sequence. Do not describe this guard as a lock, do
// not claim it makes a second collision impossible, and do not let a future
// change quietly widen that claim - the failure being fixed here was PARTLY
// an overclaim about how well a stale, unread check protects anyone. This
// guard only narrows the window from "no check at all" to "a check that runs
// milliseconds before launch"; it does not close it.
//
// OUT OF SCOPE, ON PURPOSE: this guard only ever READS a claim file. Having
// Launch also WRITE one of its own - so a THIRD session sees THIS console
// holding the box - is the symmetric half of this idea, and it carries a
// real stale-lock hazard if the writing process dies (crash, kill -9, power
// loss) while still holding it: a claim file with no writer left alive is
// worse than no claim file, because it looks authoritative and is not. That
// needs its own design (a heartbeat, a PID+liveness check, an expiry - none
// of which this change makes any decision about) and is deliberately not
// built here. Note, though, that the console's OWN runs are already
// discoverable by signal 1 above, since a console-launched run is itself a
// `rigbench gamerun` process - so even without this console writing its own
// claim file, ANOTHER console instance checking THIS device still sees this
// console's own run as "active" and refuses to double-launch onto it.
type SSH struct {
	Host       string // ssh alias or host
	RemoteBin  string // absolute path to rigbench on the device
	RemoteWork string // absolute path to the device's rigbench-work dir
	ctlPath    string // ControlMaster socket path
	ctlErr     error  // set if sshControlDir refused to trust an existing control directory; run() fails closed rather than using it

	// runFn performs one remote command; it defaults to runOverSSH (a real
	// `ssh` invocation) but is a field, not a bare call, so tests can
	// substitute a fake and exercise Launch/Doctor/Read's error-sanitization
	// paths without a real device or network. See ssh_test.go's
	// TestSSHErrorsNeverLeakPathsOrRemoteOutput.
	runFn sshRunFunc
}

// sshRunFunc runs one already-fully-built remote command line (opts are the
// ssh transport options, host is the target, remote is the shell command to
// execute there) and returns what it printed on stdout, or an error.
//
// ctx is first because every call here is work that happens ON THE DEVICE
// UNDER TEST and must be stoppable: for Read it is the HTTP request's context,
// cancelled when the client closes its EventSource, and for Launch/Doctor it
// carries a deadline (see sshCommandTimeout).
type sshRunFunc func(ctx context.Context, opts []string, host, remote string) ([]byte, error)

// runOverSSH is the production sshRunFunc: it shells out to the real `ssh`
// binary. remote is a single string handed to ssh as ITS command argument,
// which ssh forwards to a shell on the far end for re-parsing - so remote
// must already be a single, fully-quoted shell command by the time it
// reaches here (see shellQuote and buildLaunch). Go's own argv handling for
// the local ssh process does nothing to protect that second, remote parse.
//
// "--" is inserted between ssh's options and its positional arguments so
// that a host value starting with "-" (e.g. a malformed --device-host flag)
// is parsed by ssh as the host, never as another option - the same
// leading-dash argument-injection concern launch.go's deviceGamePattern
// comment raises for device/game/ladder applies here to host, even though
// host is operator-supplied config rather than HTTP input.
//
// exec.CommandContext, NOT exec.Command: an `ssh` that hangs (an unreachable
// device, a half-open TCP connection, a remote command that never returns)
// would otherwise block forever, holding a goroutine AND a live process
// against the machine being measured, with nothing able to stop it. With a
// context, a client that closes its event stream - or a Launch/Doctor that
// exceeds sshCommandTimeout - kills the local ssh process, which tears down
// the channel to the device with it.
func runOverSSH(ctx context.Context, opts []string, host, remote string) ([]byte, error) {
	args := append(opts, "--", host, remote)
	return exec.CommandContext(ctx, "ssh", args...).Output()
}

// sshOpts returns the multiplexing options every invocation shares.
//
// The spec requires ONE connection, established before the game launches, so
// that no SSH handshake or process spawn happens on the device mid-capture. The
// observer is on the controller, so the effect is far weaker than an on-device
// GUI - but it is not zero, and the perturbation gate holds this path to the
// same bar rather than assuming it is safe. ControlPersist keeps the master
// alive between polls so each Read is a channel on an existing connection, not
// a new TCP+auth round trip.
func (s *SSH) sshOpts() []string {
	return []string{
		"-o", "ControlMaster=auto",
		"-o", "ControlPath=" + s.ctlPath,
		"-o", "ControlPersist=10m",
	}
}

// sshCommandTimeout bounds the two calls that have no client context to
// inherit. Launch and Doctor are request/response, not streams: Launch hands
// systemd-run a unit and returns immediately (the RUN itself is detached and
// deliberately outlives this - that is the point of systemd-run --user), and
// doctor is a probe that prints a report. Neither has any business taking a
// minute, so a minute is the ceiling at which this driver gives up rather than
// leaving an `ssh` wedged against the device forever. The status poll does NOT
// use this: it takes the HTTP request's own context instead, so it lives
// exactly as long as the client watching it.
const sshCommandTimeout = 60 * time.Second

// run executes one remote command over the shared connection via s.runFn.
func (s *SSH) run(ctx context.Context, remote string) ([]byte, error) {
	if s.ctlErr != nil {
		// sshControlDir refused to trust the directory meant to hold the
		// ControlMaster socket (see its comment) - fail closed rather than
		// silently placing that socket somewhere another local user could
		// reach. Full detail is server-side only; ctlErr may itself name a
		// local path, and this return value can reach an HTTP response
		// verbatim (see the CONTRACT FOR IMPLEMENTERS blocks in
		// launch.go/events.go).
		fmt.Fprintf(os.Stderr, "uiserver/ssh: refusing to run on %s: control directory is not safe to use: %v\n", s.Host, s.ctlErr)
		return nil, fmt.Errorf("ssh control directory on this host is not safe to use; see the server log for detail")
	}
	return s.runFn(ctx, s.sshOpts(), s.Host, remote)
}

// sshControlDir returns a directory only this user can read, write, or
// traverse, for the ControlMaster socket. It deliberately avoids handing back
// the bare system temp dir: on a typical Linux box that is the shared,
// world-writable /tmp, where a predictable socket path lets another local
// user race the file into existence ahead of this driver and hijack the
// multiplexed connection. SteamOS (like most modern distros) sets
// XDG_RUNTIME_DIR to a per-user, mode-0700 directory for exactly this
// purpose; when it is unset, this falls back to ~/.rigbench/ssh - the same
// ~/.rigbench directory that already holds devices.json, so this adds no new
// footprint on disk.
//
// That fallback was previously a per-uid subdirectory of the system temp
// dir, which is what THIS FILE'S OWN CALLER, NewSSH, used to build the
// ControlPath from: on the very first real-hardware run of the console
// (2026-08-02, macOS controller, host alias "steammachine") that produced
//
//	/var/folders/y3/bm5l9ys942566zckjgrjdpcm0000gp/T/rigbench-uid-502/rigbench-ssh-steammachine.sock
//
// - 96 bytes before ssh even starts appending its own random ControlMaster
// suffix (e.g. ".p8lttpCskhb6sNRe", 17 more), and unix_listener's sun_path
// limit is 104. Every ssh call failed with "too long for Unix domain
// socket", Doctor/Launch/Read all returned generic 409s, and the device
// itself was completely healthy - the ControlPath was the only thing wrong.
// $TMPDIR on macOS is that long PER-PROCESS-RANDOM path (unlike Linux's flat
// /tmp), so this is not a one-off: it recurs on every real-hardware
// connection until the base directory itself is short. ~/.rigbench/ssh is
// short and stable across runs, and NewSSH no longer interpolates the host
// name into the filename at all (see NewSSH) - so do not "tidy" this back to
// a $TMPDIR-based or per-uid-suffixed path; that is exactly the regression
// that caused the outage above.
//
// os.MkdirAll is NOT sufficient on its own to guarantee that privacy: it
// returns nil for a directory that ALREADY EXISTS, regardless of who owns it
// or what mode it has, and it follows symlinks. On a shared box with
// XDG_RUNTIME_DIR unset - exactly the case this fallback exists for - a
// local user who pre-creates the path (as a world-writable directory, or as
// a symlink into a directory they control) before this process's first run
// would otherwise go completely undetected, and this process would place its
// ControlMaster socket wherever that attacker chose. So after MkdirAll, the
// directory is Lstat'd - NOT Stat, which would follow a symlink, exactly the
// case being guarded against - and rejected unless it is a real directory
// with mode 0700 (owner check is platform-specific; see
// verifyControlDirOwnerAndMode in ssh_unix.go / ssh_windows.go).
func sshControlDir() (string, error) {
	if d := os.Getenv("XDG_RUNTIME_DIR"); d != "" {
		return d, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolving home directory for the ssh control socket dir: %w", err)
	}
	dir := filepath.Join(home, ".rigbench", "ssh")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("creating %s: %w", dir, err)
	}
	fi, err := os.Lstat(dir)
	if err != nil {
		return "", fmt.Errorf("stat %s: %w", dir, err)
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("%s is a symlink, refusing to trust it for the ssh control socket", dir)
	}
	if !fi.IsDir() {
		return "", fmt.Errorf("%s is not a directory", dir)
	}
	if err := verifyControlDirOwnerAndMode(dir, fi); err != nil {
		return "", err
	}
	return dir, nil
}

// NewSSH returns an SSH driver. It implements both Launcher and StatusSource.
func NewSSH(host, remoteBin, remoteWork string) *SSH {
	s := &SSH{Host: host, RemoteBin: remoteBin, RemoteWork: remoteWork, runFn: runOverSSH}
	dir, err := sshControlDir()
	if err != nil {
		// Fail closed (see run()) rather than falling back to an unsafe
		// path - ctlErr is checked on every call, so this driver simply
		// refuses to talk to the device until the offending directory is
		// fixed or removed.
		s.ctlErr = err
		return s
	}
	// The filename template is the SAME literal string, "rigbench-%C.sock",
	// for every host - "%C" is ssh's own token (a hash of local host, remote
	// host, port, and user), which SSH ITSELF expands when it opens the
	// ControlMaster socket, so "one socket per host, per user" (this
	// directory is already per-user; see sshControlDir) still holds without
	// this code ever seeing the expanded value. This is not a style
	// preference: interpolating host directly (the previous code read
	// fmt.Sprintf("rigbench-ssh-%s.sock", host)) is what caused a real
	// hardware failure (see sshControlDir's comment for the full trace) -
	// every byte of a long device alias like "steammachine.lan.example.com"
	// landed straight in sun_path, and ssh's own ControlMaster suffix pushed
	// it over the 104-byte limit. %C is a fixed-length hash, so the alias's
	// length can never matter again; see
	// TestSSHControlPathLeavesRoomForSSHsSocketSuffix, which pins that a
	// realistically long alias still leaves comfortable headroom.
	s.ctlPath = filepath.Join(dir, "rigbench-%C.sock")
	return s
}

// shellQuote wraps v in single quotes for the REMOTE shell, escaping any
// single quote it contains, so v reaches the far end as exactly one argument
// no matter what it contains. This is defence in depth, not a substitute for
// launch.go's deviceGamePattern/ladderPattern: those gate what an HTTP
// caller may put in a LaunchRequest, but a runID reaching Read (below) never
// passes through them at all - it is the raw {id} URL path segment matched
// by events.go's route. `exec.Command("ssh", host, cmd)` hands cmd to a
// REMOTE shell that re-parses it; Go's own argv quoting for the local ssh
// process protects none of that second parse, so every value interpolated
// into a remote command line in this file goes through shellQuote, full stop.
func shellQuote(v string) string {
	return "'" + strings.ReplaceAll(v, "'", `'\''`) + "'"
}

// systemdUnsafeUnitChar matches anything that is not safe to use verbatim in
// a systemd unit name component. See sanitizeUnitName.
var systemdUnsafeUnitChar = regexp.MustCompile(`[^A-Za-z0-9:_-]`)

// sanitizeUnitName makes v safe to use as (part of) a systemd unit name.
// launch.go's deviceGamePattern permits "." in a game id - e.g. "my.game" is
// a perfectly valid recipe id - but "." is NOT safe in a unit name: systemd
// parses the text after the LAST "." as the unit's TYPE SUFFIX (.service,
// .socket, .timer, ...) and refuses to start a unit whose computed suffix it
// doesn't recognize. A dotted game id would otherwise produce e.g.
// "rigbench-my.game-1785785553", which systemd reads as unit
// "rigbench-my" of type ".game-1785785553" and rejects - a failure the
// operator would only ever see in the server log (Doctor/Launch's own error
// sanitization hides the systemd-run stderr that explains it), not as an
// actionable message. Every other character deviceGamePattern allows
// (letters, digits, dash, underscore) is already unit-safe, so only "."
// needs replacing; the replacement is "-" to keep the name readable.
func sanitizeUnitName(v string) string {
	return systemdUnsafeUnitChar.ReplaceAllString(v, "-")
}

// buildLaunch is pure so the exact remote command is pinned by tests rather
// than discovered on hardware. nowUnix is injected for the same reason.
//
// Ladder, BuildID, Settings and CacheWarmed are all OPTIONAL request fields
// (see LaunchRequest) and are appended conditionally, in that order, right
// after --game and before the fixed flags every launch always carries. Each
// is omitted from the command line entirely when absent, rather than
// forwarded as an empty flag value or a bare "--cache-warmed=false": an
// absent claim and an explicit empty/false one must stay distinguishable to
// anything reading the remote command line later (a log, `ps`, a future
// debugging session), and omitting the flag is also exactly what an operator
// typing `rigbench gamerun` by hand with the box unchecked would produce -
// this driver does not get to look more thorough than the CLI it is
// wrapping.
func (s *SSH) buildLaunch(req LaunchRequest, nowUnix int64) (cmd, runID, statusFile string) {
	runID = fmt.Sprintf("%s-%d", req.Game, nowUnix)
	statusFile = path.Join(s.RemoteWork, "status-"+runID+".json")
	// The unit name is derived from, but is NOT the same string as, runID -
	// see sanitizeUnitName. runID itself keeps req.Game verbatim (dots and
	// all) everywhere else, since it is a display/correlation id, not a
	// systemd identifier.
	unit := "rigbench-" + sanitizeUnitName(runID)

	parts := []string{
		"systemd-run --user",
		"--unit=" + shellQuote(unit),
		shellQuote(s.RemoteBin), "gamerun",
		"--game", shellQuote(req.Game),
	}
	// Ladder is required by the remote `rigbench gamerun` only for a recipe
	// that is NOT fixed_route (see cmd/rigbench/gamerun_cmd.go's
	// `if !recipe.IsFixedRoute()`) - a fixed_route recipe drives a route, not
	// a ladder, and takes Settings (below) as its claim instead. This driver
	// does not hold a copy of that per-recipe distinction (see server.go's
	// "no benchmark logic" package doc), so it passes --ladder when supplied
	// and otherwise leaves the remote CLI to enforce "ladder required for
	// THIS recipe" itself, exactly as it would for a hand-typed invocation
	// missing the flag.
	//
	// req.Ladder is joined onto s.RemoteWork, exactly like --bundles/--store/
	// --recipes/--routes/--status-file below, rather than passed verbatim.
	// This is not optional polish: on the first real-hardware launch of a
	// non-fixed_route recipe (2026-08-02, device "steammachine"), a verbatim
	// "plans/alien-4k.yaml" failed immediately with
	//
	//	open plans/alien-4k.yaml: no such file or directory
	//
	// because gamerun.LoadLadder does a plain os.ReadFile(path) with no base
	// directory of its own, and this command runs under `systemd-run --user`
	// (see this type's doc comment, rule 1) with no WorkingDirectory set - a
	// relative path has nothing to resolve against on the device. Meanwhile
	// launch.go's validateLaunchRequest deliberately REJECTS an absolute
	// ladder (leading "/") as a traversal guard. Taken together, before this
	// join existed, there was no legal Ladder value a caller could send that
	// would ever work: relative fails to open, absolute fails validation. Do
	// not "simplify" this path.Join away to match --game's plain shellQuote
	// above - that reintroduces the exact failure observed on hardware, for
	// every menu-nav and standalone recipe (i.e. everything except the
	// handful of fixed_route recipes, which take no ladder at all).
	//
	// This also changes what validateLaunchRequest's "relative, no leading
	// '/', no '..'" rule is FOR. Before this join, that rule read like a
	// generic path-shape sanity check. With the join in place, it is a
	// CONTAINMENT guard: it is the only thing standing between req.Ladder and
	// gamerun.LoadLadder reading a file outside s.RemoteWork on the device. A
	// ".." segment is the real escape vector - it walks back out of
	// s.RemoteWork after the join, e.g. path.Join("/work", "../etc/passwd")
	// is "/etc/passwd" - a leading "/" does not actually escape the join
	// (path.Join("/work", "/etc/passwd") normalizes to "/work/etc/passwd",
	// still inside), but is rejected anyway, both because Ladder is
	// documented as relative and because relying on path.Join's normalizing
	// away a leading slash, rather than refusing it outright, is exactly the
	// kind of "technically safe today" reasoning this containment guard
	// exists to not have to make. Do not relax either check just because the
	// join makes them look redundant - the join is what gives them their job.
	if req.Ladder != "" {
		parts = append(parts, "--ladder", shellQuote(path.Join(s.RemoteWork, req.Ladder)))
	}
	if req.BuildID != "" {
		parts = append(parts, "--build-id", shellQuote(req.BuildID))
	}
	if req.Settings != "" {
		parts = append(parts, "--settings", shellQuote(req.Settings))
	}
	// --cache-warmed is a boolean flag with NO argument (flag.Bool): its mere
	// presence on the command line sets it true, so - unlike the string
	// fields above - there is no quoting to do and no "empty value" state to
	// avoid. It is added only when the operator affirmatively made the claim;
	// every other launch gets the CLI's own default (false), which is the
	// deliberately conservative behavior this driver must never override.
	if req.CacheWarmed {
		parts = append(parts, "--cache-warmed")
	}
	parts = append(parts,
		"--status-file", shellQuote(statusFile),
		"--bundles", shellQuote(path.Join(s.RemoteWork, "bundles")),
		"--store", shellQuote(path.Join(s.RemoteWork, "index.sqlite")),
		"--recipes", shellQuote(path.Join(s.RemoteWork, "recipes/games")),
		"--routes", shellQuote(path.Join(s.RemoteWork, "routes")),
	)
	cmd = strings.Join(parts, " ")
	return cmd, runID, statusFile
}

// logRemoteFailure writes the FULL, unsanitized failure detail - exit status,
// stdout, stderr - to this process's own stderr, never to anything that
// becomes an HTTP response. handleDoctor and handleLaunch forward Launcher's
// returned error text to an unauthenticated loopback caller VERBATIM (see the
// CONTRACT FOR IMPLEMENTERS block in launch.go), so anything worth an
// operator seeing has to be captured here, in the server's own log
// (journalctl / the `rigbench ui` console), instead of returned.
//
// stdout/stderr are logged with %q, not %s, for the same reason events.go's
// sendComment/log lines use %q for attacker-influenced text: %q escapes
// control characters and newlines instead of writing them to the log
// verbatim, so remote output crafted to contain them cannot forge fake log
// lines or emit terminal escape sequences into whatever is tailing this
// process's output.
func logRemoteFailure(op string, host string, err error, out []byte) {
	stderr := ""
	if ee, ok := err.(*exec.ExitError); ok {
		stderr = string(ee.Stderr)
	}
	fmt.Fprintf(os.Stderr, "uiserver/ssh: %s on %s: %v\nstdout: %q\nstderr: %q\n", op, host, err, out, stderr)
}

// enumFailedSentinel is printed by activeGamerunUnitsCmd, and ONLY by it,
// when the unit-enumeration stage itself (`systemctl --user list-units`)
// fails - see activeGamerunUnitsCmd's comment for the real, non-exotic way
// this happens (the user's systemd/dbus session not being up yet) and for
// why "enumeration failed" MUST be distinguishable from "enumeration
// succeeded and found nothing". preflightNoActiveRun treats this exact
// string as "couldn't tell", not "must be free", and fails closed - see its
// own comment.
//
// No real unit name can ever equal this bare string and be mistaken for it:
// `systemctl --user list-units --type=service` always prints full unit names
// WITH their ".service" suffix (e.g. "sffix.service"), so a real match is
// always compared for exact equality against a string that itself carries no
// such suffix - see preflightNoActiveRun's `text == enumFailedSentinel`
// check, which is exact-equality, not a substring/prefix test, for exactly
// this reason.
const enumFailedSentinel = "RIGBENCH_ENUM_FAILED"

// activeGamerunUnitsCmd is one remote pipeline, run in a SINGLE round trip,
// that reports one of three outcomes for whether a rigbench run is already
// active on the device: FREE (empty stdout), BUSY (one or more unit names,
// one per line - see below for how a unit qualifies), or COULD NOT TELL
// (enumFailedSentinel, and nothing else). All three states are read from
// stdout alone; see preflightNoActiveRun for how each is handled.
//
// A unit is BUSY not by name but by its ACTUAL COMMAND: this pipeline lists
// every currently-RUNNING user unit and keeps only those whose ExecStart
// contains "gamerun" as a whole word (see the grep -w note below) - i.e.
// every unit that is, in fact, a `rigbench gamerun` invocation, regardless of
// what the unit happens to be named. The unit name is whatever
// `systemd-run --unit=` the LAUNCHING session chose (buildLaunch above picks
// "rigbench-<runID>", but nothing stops a different tool, or an operator's
// own `systemd-run --user --unit=sffix ...`, from picking anything else), and
// `systemctl show -p Description` on such a unit is just "<unit>.service" -
// it echoes the name back, it does not describe what the unit runs. A check
// that matched on the name would not have caught either half of the
// 2026-08-05 collision this guard exists for (see this type's doc comment):
// grepping ExecStart is what makes the check true regardless of which
// session named the unit what.
//
// `systemctl --user show "$u" -p ExecStart` prints an EMPTY ExecStart line
// for a unit that is not actually running (confirmed against a real
// systemd-run --user unit before relying on this shape - a finished or failed
// unit still shows up briefly in some states with ExecStart populated from
// its last invocation, which is exactly why --state=running is also part of
// the list-units filter above, not left to ExecStart emptiness alone to
// decide "running").
//
// THREE THINGS in this shape were each found to be wrong by actually running
// it locally (with a stand-in systemctl) before trusting it - the same advice
// this comment gives future readers is what caught all three:
//
//  1. ENUMERATION FAILURE WAS SILENTLY TREATED AS "FREE" (the review-round-1
//     finding - CRITICAL). The very first version of this command piped
//     `systemctl --user list-units ...` straight into `awk | while read`,
//     with no check on list-units' OWN exit status at all. `systemctl --user`
//     failing to reach the user's session/dbus bus is NOT exotic - it is the
//     standard condition right after a reboot, or over an SSH session
//     without a full PAM login - and it is entirely plausible on a Steam
//     Machine. When list-units fails that way, it prints its error to
//     STDERR and produces NO STDOUT, so the downstream `awk | while read`
//     loop simply never runs its body (zero lines of input) - and per POSIX,
//     a `while` loop whose body never executes exits 0. The result:
//     err == nil, out == "" - EXACTLY what a genuinely free, fully-working
//     device also reports. preflightNoActiveRun could not tell "confirmed
//     free" from "could not check at all", so it read the failure as
//     "free" and let Launch proceed - failing OPEN, the opposite of this
//     guard's entire purpose, on a failure mode common enough to hit in
//     practice. The fix: list-units' output is captured into `out` FIRST,
//     its exit status ($?) is checked EXPLICITLY as `rc`, and only a
//     confirmed rc=0 proceeds to the per-unit loop; a nonzero rc prints
//     enumFailedSentinel and stops - so "couldn't tell" now has its own,
//     distinct stdout shape that free/busy can never accidentally produce.
//  2. THE LAST-MATCHED-UNIT EXIT CODE BUG (caught in the first round of local
//     verification, before review). The shell's `&&` short-circuits on every
//     unit whose ExecStart does NOT contain "gamerun" - the ordinary case,
//     since a device normally runs other user units too - and the exit
//     status of a `while` loop is the exit status of the LAST command its
//     body ran. So whenever the LAST unit list-units happened to enumerate
//     was not a gamerun run (most of the time, on a free box, since
//     enumeration order is not under this command's control), the loop
//     itself exited 1 even though stdout was completely correct. Fixed with
//     a trailing "|| true" on the loop body, so a non-match never flips the
//     loop's own exit status - stdout content remains the only busy/free
//     signal for THIS stage (outcome 1 above is what now guards the
//     enumeration stage itself).
//  3. SUBSTRING MATCHING ON "gamerun" OVER-MATCHES. Plain `grep -q gamerun`
//     matches ANY ExecStart containing "gamerun" as a substring, including
//     an unrelated program at a path like "/opt/tools/batgamerunner". That
//     direction of error is SAFE (it over-refuses, never under-refuses), so
//     it was not blocking, but it is cheap to tighten without adding any
//     under-refusal risk: `grep -qw gamerun` requires "gamerun" to appear as
//     a whole word (bounded by non-word characters). Every real
//     `rigbench gamerun` invocation still matches - "gamerun" is always its
//     own space-delimited argv token - while a decoy path where "gamerun" is
//     only a substring of a longer single token (like "batgamerunner") no
//     longer does. This is a narrowing, not a fix for a correctness bug: a
//     contrived decoy token like "gamerun-helper" (hyphen-bounded, so still
//     "a whole word" to grep -w) would still over-match; that residual is
//     accepted because it still only ever over-refuses, never under-refuses.
const activeGamerunUnitsCmd = `out=$(systemctl --user list-units --type=service --state=running --no-pager --plain --no-legend); rc=$?; if [ "$rc" -ne 0 ]; then printf '` + enumFailedSentinel + `\n'; else printf '%s\n' "$out" | awk 'NF{print $1}' | while read u; do systemctl --user show "$u" -p ExecStart | grep -qw gamerun && echo "$u" || true; done; fi`

// boxClaimFileName is the well-known, convention-based name a session writes
// under RemoteWork to say "I am using this box" - see this type's doc comment
// for the incident that convention alone failed to prevent, twice. This guard
// only ever READS the file; see the "OUT OF SCOPE" paragraph above for why
// writing one is a separate, not-yet-built piece of work.
const boxClaimFileName = "BOX-CLAIM.txt"

// claimPresentSentinel and claimAbsentSentinel let one remote round trip
// report BOTH "does the file exist" and "what does it say", unambiguously.
// Without a sentinel, an empty command output would be ambiguous between "the
// file does not exist" and "the file exists and is empty" - and existence
// alone, with no readable content at all, is still the refusal condition (see
// preflightNoClaimFile).
const (
	claimPresentSentinel = "RIGBENCH_CLAIM_PRESENT"
	claimAbsentSentinel  = "RIGBENCH_CLAIM_ABSENT"
)

// maxClaimBytesFetched bounds how much of BOX-CLAIM.txt is ever pulled off
// the device, at the remote `head -c`, BEFORE it reaches this process at all.
// The file is meant to hold one short human-written line (see
// boxClaimFileName); it is written by another agent/session, so it is
// untrusted, and nothing stops it from being enormous, by mistake or
// otherwise. This is defence in depth alongside sanitizeClaimExcerpt's own
// (much smaller) rune cap below - two independent bounds, at two different
// layers, rather than trusting either alone.
const maxClaimBytesFetched = 4096

// claimCheckCmd returns the remote command that answers preflightNoClaimFile
// in one round trip: it exists-checks BOX-CLAIM.txt and, only if present,
// prints a sentinel followed by up to maxClaimBytesFetched bytes of its
// content - never in the other order, and never bytes at all when the file is
// absent, so the sentinel alone is enough for the caller to branch on without
// having to guess from content shape.
func (s *SSH) claimCheckCmd() string {
	p := shellQuote(path.Join(s.RemoteWork, boxClaimFileName))
	return fmt.Sprintf(
		`if [ -f %s ]; then printf '%s\n'; head -c %d -- %s; else printf '%s\n'; fi`,
		p, claimPresentSentinel, maxClaimBytesFetched, p, claimAbsentSentinel,
	)
}

// maxClaimExcerptRunes bounds the excerpt of a claim file's holder line that
// this driver will ever put in front of an operator or a log line - a second,
// independent, much tighter cap than maxClaimBytesFetched above, applied
// entirely in Go rather than trusted to the remote shell.
const maxClaimExcerptRunes = 200

// claimSeparatorRunes are the punctuation characters a hand-written claim
// file commonly uses to draw a banner/rule line, e.g.
// "=========================================================". This is not
// a hypothetical: it is the exact shape of the real BOX-CLAIM.txt that
// motivated this function, whose first line is one long run of "=" wrapped
// around the actual holder text on the line below it.
const claimSeparatorRunes = "=-_*#~+"

// isSeparatorLine reports whether line - already known non-empty after
// TrimSpace - consists ENTIRELY of characters from claimSeparatorRunes
// interspersed with whitespace, i.e. a banner/rule a human drew to set off
// the real content, not the content itself. Because line came from
// firstMeaningfulLine's TrimSpace, it contains at least one non-whitespace
// rune; if that rune (or any other) is not one of claimSeparatorRunes, this
// returns false on the spot.
//
// This is a single linear pass over line with no backtracking, recursion, or
// nested scan, so it cannot be made pathological by a crafted line: its cost
// is bounded by len(line), which is itself already bounded by
// maxClaimBytesFetched bytes before this code ever runs (see that constant's
// comment) - a "single enormous separator line" costs no more than the fetch
// cap already allows for any other line.
func isSeparatorLine(line string) bool {
	for _, r := range line {
		if unicode.IsSpace(r) {
			continue
		}
		if !strings.ContainsRune(claimSeparatorRunes, r) {
			return false
		}
	}
	return true
}

// firstMeaningfulLine returns the first line of raw that actually carries
// information, or "" if none does. Two kinds of line are skipped, not one:
//
//   - Blank lines (empty after TrimSpace).
//   - Pure separator/banner lines (isSeparatorLine) - a line of nothing but
//     repeated rule punctuation like "===...===", which a human draws to set
//     off the real content but which is not itself the holder's words.
//
// A claim file's holder text may lead with either or both of these before
// the first thing an operator actually wrote; this returns that first real
// line, and "" only when the file has no such line anywhere in it (every
// line is blank, separator, or both).
func firstMeaningfulLine(raw string) string {
	for _, line := range strings.Split(raw, "\n") {
		t := strings.TrimSpace(line)
		if t == "" || isSeparatorLine(t) {
			continue
		}
		return t
	}
	return ""
}

// sanitizeClaimExcerpt turns a claim file's raw content into AT MOST ONE
// short line safe to place in an HTTP error response or a log line.
// BOX-CLAIM.txt is written by another agent/session - this driver does not
// control, and must not trust, its content - so the same rule events.go's
// sendComment/log lines already follow for attacker-influenced text applies
// here: %q, not the raw bytes.
//
// Three things are done, in order, and all three matter:
//
//  1. Only the FIRST MEANINGFUL LINE is kept (firstMeaningfulLine) - never
//     the whole file - so a claim file crafted with embedded newlines cannot
//     make this driver emit more than the one line the spec calls for.
//  2. It is capped to maxClaimExcerptRunes RUNES (not bytes - truncating on
//     bytes could split a multi-byte UTF-8 sequence and produce an invalid
//     tail; %q below would still escape that safely, but truncating on runes
//     avoids manufacturing garbled-looking output in the first place) - so a
//     claim file with a single, newline-free line of any length cannot make
//     this driver's response or log line unbounded.
//  3. The (possibly truncated) line is rendered with fmt's %q verb -
//     strconv.Quote semantics - which escapes control characters, embedded
//     quotes, and any invalid UTF-8 byte as \xNN, \n, \t, etc., rather than
//     writing them verbatim. A NUL byte, an ANSI escape sequence, or a
//     literal newline smuggled past step 1 (e.g. a lone '\r' this driver's
//     "\n" split does not act on) all come out as inert printable escapes,
//     never as raw control bytes reaching a terminal, a log tailer, or the
//     JSON response body.
//
// Returns "" if raw has no meaningful line at all - every line blank, a pure
// separator, or both. The caller still refuses the launch (the file's mere
// EXISTENCE is the signal), it just has no holder text to add to the message.
func sanitizeClaimExcerpt(raw string) string {
	line := firstMeaningfulLine(raw)
	if line == "" {
		return ""
	}
	runes := []rune(line)
	if len(runes) > maxClaimExcerptRunes {
		runes = runes[:maxClaimExcerptRunes]
	}
	return fmt.Sprintf("%q", string(runes))
}

// preflightDeviceIsFree is the ADVISORY, NOT ATOMIC device-side check
// documented in full in this type's doc comment (the fifth rule) - read that
// before changing anything here. It runs immediately before systemd-run and
// refuses the launch if either signal says the box is busy. Returning nil
// here does NOT mean the device is guaranteed free at the moment systemd-run
// actually runs a few milliseconds later - it means neither signal caught
// anything AT THE TIME OF THIS CHECK.
//
// Both sub-checks fail CLOSED on "could not tell" rather than treating it as
// "must be free" - the whole point of this guard is to be conservative about
// launching onto a possibly-busy box, and silently proceeding on an
// inconclusive check would reopen exactly the gap this guard closes. There
// are TWO distinct ways "could not tell" shows up, and both are handled,
// deliberately, because review found the first version of this guard only
// actually handled one of them:
//
//   - A TRANSPORT failure: the ssh round trip itself errors (err != nil from
//     s.run) - network trouble, the local `ssh` binary missing, a context
//     deadline. Both sub-checks return early on this.
//   - The remote command COMPLETES (err == nil) but reports it could not
//     actually answer the question - e.g. `systemctl --user` failing to
//     reach the user's session bus, which is common right after a reboot or
//     over an SSH session without a full PAM login, not a rare corner case.
//     A naive pipeline swallows this as empty stdout, indistinguishable from
//     "confirmed free" - see activeGamerunUnitsCmd's comment, point 1, for
//     the real bug this was and the enumFailedSentinel fix. Claim-file
//     presence has no equivalent failure mode of its own (`[ -f ... ]`
//     itself does not fail the way `systemctl --user` can), so
//     preflightNoClaimFile only needs the transport-error case.
func (s *SSH) preflightDeviceIsFree(ctx context.Context) error {
	if err := s.preflightNoActiveRun(ctx); err != nil {
		return err
	}
	return s.preflightNoClaimFile(ctx)
}

// preflightNoActiveRun implements signal 1 (see this type's doc comment):
// it refuses the launch if activeGamerunUnitsCmd finds any currently-running
// unit whose ExecStart is a `rigbench gamerun` invocation, no matter what
// that unit is named - and ALSO refuses if activeGamerunUnitsCmd could not
// answer the question at all (enumFailedSentinel), rather than reading that
// as "no units found" - see activeGamerunUnitsCmd's comment, point 1, for the
// real, non-exotic failure mode (a not-yet-up user session/dbus bus) this
// exists to catch, and preflightDeviceIsFree's comment for why this check
// needs a second failure branch that preflightNoClaimFile does not.
func (s *SSH) preflightNoActiveRun(ctx context.Context) error {
	out, err := s.run(ctx, activeGamerunUnitsCmd)
	if err != nil {
		// Fail closed (see preflightDeviceIsFree) - and out/err may hold raw
		// remote stderr, so neither reaches the returned error; see the
		// CONTRACT FOR IMPLEMENTERS block in launch.go.
		logRemoteFailure("preflight: checking for an active rigbench run", s.Host, err, out)
		return fmt.Errorf("could not verify device %s has no rigbench run already active; refusing to launch out of caution - see the server log for detail", s.Host)
	}
	text := strings.TrimSpace(string(out))
	switch {
	case text == enumFailedSentinel:
		// The remote pipeline itself completed (err == nil above) but is
		// telling us, explicitly, that it could not enumerate running units -
		// see activeGamerunUnitsCmd's comment, point 1. This is NOT the same
		// as "enumerated zero units": treating it as free is exactly the
		// review-round-1 defect. Fail closed exactly like a transport error,
		// and log the (non-secret, but still not an operator-facing string)
		// fact server-side rather than composing it into the client message.
		fmt.Fprintf(os.Stderr, "uiserver/ssh: preflight: could not enumerate running units on %s (systemctl --user list-units failed - is the user session/dbus bus up?); refusing to launch out of caution\n", s.Host)
		return fmt.Errorf("could not verify device %s has no rigbench run already active (systemctl --user could not enumerate running units); refusing to launch out of caution - see the server log for detail", s.Host)
	case text != "":
		// text is the raw stdout of a remote systemctl pipeline - one unit
		// name per line - which the CONTRACT FOR IMPLEMENTERS block in
		// launch.go forbids returning verbatim in an error, even though a
		// systemd unit name is a fairly narrow charset in practice. It is
		// logged in full, server-side, with %q for the same reason
		// events.go's log lines use %q on attacker/remote-influenced text -
		// the refusal the operator sees names the device, not the unit.
		fmt.Fprintf(os.Stderr, "uiserver/ssh: refusing to launch on %s: a rigbench run already appears active: %q\n", s.Host, text)
		return fmt.Errorf("device %s already appears to be running a rigbench benchmark; refusing to launch a second one on the same box - see the server log for which unit", s.Host)
	}
	return nil
}

// preflightNoClaimFile implements signal 2 (see this type's doc comment): it
// refuses the launch if boxClaimFileName exists under RemoteWork, and - when
// it does - includes a sanitized excerpt of its first meaningful line so the
// operator sees who holds the box. This is the signal that would actually
// have prevented the 2026-08-05 incident.
func (s *SSH) preflightNoClaimFile(ctx context.Context) error {
	out, err := s.run(ctx, s.claimCheckCmd())
	if err != nil {
		logRemoteFailure("preflight: checking for "+boxClaimFileName, s.Host, err, out)
		return fmt.Errorf("could not verify device %s has no active box claim; refusing to launch out of caution - see the server log for detail", s.Host)
	}
	text := string(out)
	switch {
	case strings.HasPrefix(text, claimAbsentSentinel):
		return nil
	case strings.HasPrefix(text, claimPresentSentinel):
		// text is untrusted content written by whatever OTHER session holds
		// the box (see this type's doc comment) - logged in full, capped and
		// %q-escaped exactly like the active-run branch above, never passed
		// as a fmt format string itself (only ever as a %s/%q ARGUMENT), so a
		// claim file crafted with '%' verbs in it cannot corrupt this log
		// line or the returned error.
		fmt.Fprintf(os.Stderr, "uiserver/ssh: refusing to launch on %s: %s present: %q\n", s.Host, boxClaimFileName, out)
		holder := sanitizeClaimExcerpt(strings.TrimPrefix(text, claimPresentSentinel))
		msg := fmt.Sprintf("device %s is claimed by another session (%s exists on the device)", s.Host, boxClaimFileName)
		if holder != "" {
			msg = fmt.Sprintf("%s, held by: %s", msg, holder)
		}
		return fmt.Errorf("%s; refusing to launch", msg)
	default:
		// Neither sentinel matched - the remote shell produced something
		// this driver did not expect (a non-POSIX `sh`, truncated output, a
		// wedged connection that returned early, ...). Fail closed exactly
		// like a transport error, rather than guessing which branch of
		// claimCheckCmd ran; out is logged, not returned, same as every
		// other remote-output sink in this file.
		logRemoteFailure("preflight: claim-file check produced unrecognized output", s.Host, nil, out)
		return fmt.Errorf("could not verify device %s has no active box claim; refusing to launch out of caution - see the server log for detail", s.Host)
	}
}

// Launch starts the run and returns immediately - the run is detached.
func (s *SSH) Launch(req LaunchRequest) (LaunchResult, error) {
	if req.Device != s.Host {
		// This driver was constructed for exactly one device (s.Host); a
		// LaunchRequest naming a different one is refused rather than run
		// anyway - see the fourth rule in this type's doc comment. Both
		// values are operator-facing identifiers (an ssh alias and a
		// registry alias), not paths or command output, so it is safe to
		// name both in the error.
		return LaunchResult{}, fmt.Errorf("this console is configured for device %q; refusing to launch a request naming device %q", s.Host, req.Device)
	}

	ctx, cancel := context.WithTimeout(context.Background(), sshCommandTimeout)
	defer cancel()

	// The fifth rule in this type's doc comment: an ADVISORY, NOT ATOMIC
	// device-side preflight, immediately before systemd-run below, for
	// exactly the incident that comment records. It shares this Launch call's
	// one bounded context/timeout with the actual launch that follows -
	// preflight-plus-launch is one logical operation with one deadline, not
	// two independent ones.
	if err := s.preflightDeviceIsFree(ctx); err != nil {
		return LaunchResult{}, err
	}

	// statusFile is discarded here on purpose: it is needed to BUILD the remote
	// command (gamerun writes it) but it is an absolute path on the device, and
	// LaunchResult - which is serialized straight to an unauthenticated caller -
	// must not carry one. See LaunchResult's comment in launch.go.
	cmd, runID, _ := s.buildLaunch(req, time.Now().Unix())

	out, err := s.run(ctx, cmd)
	if err != nil {
		// The error returned here goes straight to the HTTP response
		// (handleLaunch does not intercept it) - see the CONTRACT FOR
		// IMPLEMENTERS block above the Launcher interface in launch.go. out
		// and err's own text can hold raw remote stderr/stdout, so neither is
		// forwarded; the full detail is logged server-side instead, and runID
		// is safe to include because it was built from req.Game, which
		// already passed launch.go's deviceGamePattern.
		logRemoteFailure("launch "+runID, s.Host, err, out)
		return LaunchResult{}, fmt.Errorf("starting run %s on %s failed; see the server log for detail", runID, s.Host)
	}
	return LaunchResult{RunID: runID}, nil
}

// Doctor runs the device's own doctor and returns its JSON verbatim. doctor
// exits non-zero when a check fails and still prints a valid report, so the
// exit code is deliberately not treated as a transport error - the report IS
// the answer, and the UI needs to say WHICH check failed.
func (s *SSH) Doctor() (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(context.Background(), sshCommandTimeout)
	defer cancel()
	out, err := s.run(ctx, shellQuote(s.RemoteBin)+" doctor --json")
	if len(out) == 0 && err != nil {
		// Same rule as Launch: handleDoctor forwards this error verbatim, so
		// err's own text (which may hold exec/ssh transport detail) is logged,
		// not returned.
		logRemoteFailure("doctor", s.Host, err, out)
		return nil, fmt.Errorf("running doctor on %s failed; see the server log for detail", s.Host)
	}
	if !json.Valid(out) {
		// out is the device's own doctor report and could contain anything
		// the device chose to print on a crash before it got as far as valid
		// JSON - it is remote output, so it is logged, not returned raw.
		logRemoteFailure("doctor (invalid JSON)", s.Host, err, out)
		return nil, fmt.Errorf("doctor on %s did not return valid JSON; see the server log for detail", s.Host)
	}
	return json.RawMessage(out), nil
}

// Read fetches the whole status file. It uses `cat`, deliberately NOT `tail -f`:
// the file is written temp+rename, so rename replaces the inode and a follower
// would watch the deleted file forever. Re-reading is safe because events[] is
// cumulative.
func (s *SSH) Read(ctx context.Context, runID string) (gamerun.Status, error) {
	// runID does NOT arrive through launch.go's validateLaunchRequest at all -
	// it is the raw {id} URL path segment matched by events.go's route, so it
	// carries none of Task 3's validation. Without this check, a crafted id
	// (e.g. containing "../") could walk statusFile's path.Join below outside
	// RemoteWork and turn a status poll into an arbitrary-file `cat` on the
	// device. Reuse deviceGamePattern rather than inventing a parallel rule:
	// every runID this driver itself generates (buildLaunch, above) is
	// req.Game - already deviceGamePattern-safe - plus "-" and digits, which
	// is strictly narrower than the pattern, so no real run is rejected here.
	if !deviceGamePattern.MatchString(runID) || strings.Contains(runID, "..") {
		return gamerun.Status{}, fmt.Errorf("run id is not a value this driver could have generated")
	}
	statusFile := path.Join(s.RemoteWork, "status-"+runID+".json")
	// ctx is the HTTP request's (see the StatusSource contract in events.go):
	// when the client closes its EventSource, this `cat` on the device under
	// test is killed rather than left to finish unobserved.
	out, err := s.run(ctx, "cat "+shellQuote(statusFile))
	if err != nil {
		// statusFile is an absolute remote path and out/err may hold raw
		// remote stderr - neither may reach the HTTP response (see the
		// CONTRACT FOR IMPLEMENTERS block above the StatusSource interface in
		// events.go). handleRunEvents already refuses to forward Read's error
		// text verbatim, but this file does not rely on that second line of
		// defense - it composes a clean message itself.
		logRemoteFailure("read status for run "+runID, s.Host, err, out)
		return gamerun.Status{}, fmt.Errorf("reading status for run %s on %s failed; see the server log for detail", runID, s.Host)
	}
	var st gamerun.Status
	if err := json.Unmarshal(out, &st); err != nil {
		// A partial read should be impossible (temp+rename is atomic), so this
		// is worth surfacing rather than retrying silently - but out is raw
		// remote file content, so it is logged, not embedded in the error.
		logRemoteFailure("parse status for run "+runID, s.Host, err, out)
		return gamerun.Status{}, fmt.Errorf("status for run %s on %s is not valid JSON; see the server log for detail", runID, s.Host)
	}
	return st, nil
}
