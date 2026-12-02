// Package steam launches/quits Steam games and checks whether one is running.
// The launch command is uniform across OS/session (steam://rungameid).
//
// Quitting goes through StopGame, NOT a bare Close. steam://close is preferred
// as the first attempt (no Steam auto-restart) but it is NOT reliable on its
// own: on 2026-08-03 it returned success while Alien: Isolation kept running
// through three benchmark passes, and a manual steam://close failed the same
// way. An earlier version of this comment claimed steam://close was "verified
// more reliable than pkill" - that is now known to be false for at least one
// real game, so StopGame closes, verifies, escalates to a kill, and verifies
// again.
//
// The is-running check deliberately excludes two false positives: the checker's
// own ps/pgrep/grep lines - a bare `pgrep -f <exe>` self-matches the command
// containing the string, which cost real debugging time (the findings log 2026-07-23) -
// and the Proton wrapper chain, which carries the game's exe path in its own
// argv and therefore matches long after the game has exited (see isWrapperLine).
package steam

import (
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// ProcessRunning reports whether exeSubstr appears in a real process line in
// `ps -eo pid,args` output, excluding two classes of false positive: lines that
// are themselves ps/pgrep/grep invocations (the self-match), and the Proton
// wrapper chain (see isWrapperLine).
func ProcessRunning(psOutput, exeSubstr string) bool {
	for _, line := range strings.Split(psOutput, "\n") {
		if !strings.Contains(line, exeSubstr) {
			continue
		}
		if isCheckerLine(line) || isWrapperLine(line) {
			continue
		}
		return true
	}
	return false
}

func isCheckerLine(line string) bool {
	for _, tool := range []string{"pgrep", "grep ", "ps -eo", "ProcessRunning"} {
		if strings.Contains(line, tool) {
			return true
		}
	}
	return false
}

// isWrapperLine excludes the Proton/pressure-vessel launch chain, which carries
// the GAME'S OWN exe path inside its argv. A substring match therefore reports
// the game as running for as long as the wrappers exist - including after the
// game itself has exited.
//
// This is not theoretical: it made a standalone benchmark run unrecoverable on
// 2026-08-03. `steam.Close` failed to stop Alien: Isolation, WaitGone could
// never see it as gone because these wrappers kept matching, and every
// subsequent pass relaunched an already-running game and timed out. Measured on
// that box: 7 processes matched "AI.exe", exactly ONE (by `ps -eo comm`) was the
// real game.
//
// Matching on `ps -eo comm` instead would be tempting, but Linux truncates comm
// to 15 characters - "Cyberpunk2077.exe" becomes "Cyberpunk2077.e" - so the
// exclusion list is kept here rather than changing the ps format under every
// caller. These markers are the wrapper binaries observed on hardware; a real
// game process line contains none of them.
func isWrapperLine(line string) bool {
	for _, marker := range []string{
		"reaper SteamLaunch",       // ubuntu12_32/reaper, the outermost wrapper
		"srt-bwrap",                // pressure-vessel's bubblewrap
		"pv-adverb",                // pressure-vessel setup helper
		"_v2-entry-point",          // SteamLinuxRuntime entry script
		"proton waitforexitandrun", // the proton script itself
	} {
		if strings.Contains(line, marker) {
			return true
		}
	}
	return false
}

// Launch starts a game via Steam. Uniform across Windows/Linux/Mac.
func Launch(appid string) error {
	return exec.Command("steam", "steam://rungameid/"+appid).Run()
}

// LaunchArgs starts a game via Steam WITH launch arguments, using the
// -applaunch form (steam://rungameid passes no args). Used by the
// standalone-benchmark path for games whose benchmark is a launch flag
// (e.g. Alien: Isolation's -benchmark). With no args it is equivalent to
// Launch but via -applaunch.
func LaunchArgs(appid string, args []string) error {
	argv := append([]string{"-applaunch", appid}, args...)
	return exec.Command("steam", argv...).Run()
}

// Close asks Steam to stop a game. NOTE: this is a request, not a guarantee -
// it returns nil as long as the `steam` command itself exits cleanly, whether
// or not the game actually died. Prefer StopGame, which verifies.
func Close(appid string) error {
	return exec.Command("steam", "steam://close/"+appid).Run()
}

// killProcess force-terminates a game by executable name. pkill's -f matches
// the FULL command line, which is how a checker's own shell invocation ends up
// killing itself - that happened on 2026-08-03 and dropped a live SSH session
// whose command line merely mentioned the exe. -x matches the executable name
// exactly instead, so only the real process is targeted.
func killProcess(exeSubstr string) error {
	return exec.Command("pkill", "-x", exeSubstr).Run()
}

// StopGame stops a game and VERIFIES it actually stopped, escalating to a kill
// if Steam's own close did nothing.
//
// This exists because steam://close silently failed on 2026-08-03: it returned
// success while Alien: Isolation kept running through three benchmark passes.
// Every later pass then relaunched an already-running game and could only time
// out, and the run produced nothing. The package's original comment claimed
// steam://close was "more reliable than pkill"; that is not true for every
// game, so the reliable path is close, verify, then kill, then verify again.
func StopGame(appid, exeName string) error {
	return stopGame(appid, exeName, Close, WaitGone, killProcess)
}

// stopGame is StopGame with its three effects injected, so the escalation
// ladder is unit-testable without a Steam install or a real game.
func stopGame(
	appid, exeName string,
	closeFn func(string) error,
	waitGoneFn func(string, time.Duration) error,
	killFn func(string) error,
) error {
	_ = closeFn(appid) // a failure here is not fatal; the verification below decides
	if waitGoneFn(exeName, closeGracePeriod) == nil {
		return nil
	}
	// The game ignored Steam. Kill it directly rather than leave the caller
	// believing it can relaunch cleanly.
	_ = killFn(exeName)
	if err := waitGoneFn(exeName, killGracePeriod); err != nil {
		return fmt.Errorf("steam: %q survived both steam://close and kill: %w", exeName, err)
	}
	return nil
}

// closeGracePeriod is how long a game gets to exit on its own after
// steam://close before it is killed. A benchmark run may be mid-frame, so this
// is generous; killGracePeriod after a signal is short because a killed process
// disappears promptly or not at all.
const (
	closeGracePeriod = 30 * time.Second
	killGracePeriod  = 10 * time.Second
)

// IsRunning checks the live process table for exeSubstr.
func IsRunning(exeSubstr string) (bool, error) {
	out, err := exec.Command("ps", "-eo", "pid,args").Output()
	if err != nil {
		return false, err
	}
	return ProcessRunning(string(out), exeSubstr), nil
}

// WaitGone polls until the process disappears or timeout elapses.
func WaitGone(exeSubstr string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		running, err := IsRunning(exeSubstr)
		if err != nil {
			return err
		}
		if !running {
			return nil
		}
		time.Sleep(2 * time.Second)
	}
	return fmt.Errorf("steam: %q still running after %s", exeSubstr, timeout)
}
