package steam

import (
	"errors"
	"testing"
	"time"
)

func TestProcessRunningDetectsRealProcess(t *testing.T) {
	ps := "  100 /home/deck/.../bin/x64/Cyberpunk2077.exe -launchedWithGamepad\n" +
		"  101 /usr/bin/gamescope\n"
	if !ProcessRunning(ps, "Cyberpunk2077.exe") {
		t.Fatal("ProcessRunning = false, but the real game exe is in the ps output")
	}
}

func TestProcessRunningIgnoresSelfMatch(t *testing.T) {
	// The classic false positive: the checker's OWN command line contains the
	// search string. This must NOT count as the game running.
	ps := "  200 bash -c pgrep -f Cyberpunk2077.exe\n" +
		"  201 grep Cyberpunk2077.exe\n" +
		"  202 ps -eo pid,args\n"
	if ProcessRunning(ps, "Cyberpunk2077.exe") {
		t.Fatal("ProcessRunning = true, but only the checker's own commands mention the exe (self-match)")
	}
}

func TestProcessRunningRealAmongSelfMatches(t *testing.T) {
	ps := "  200 bash -c pgrep -f Cyberpunk2077.exe\n" +
		"  100 Z:\\common\\Cyberpunk 2077\\bin\\x64\\Cyberpunk2077.exe\n"
	if !ProcessRunning(ps, "Cyberpunk2077.exe") {
		t.Fatal("ProcessRunning = false, but a real game line is present alongside the self-match")
	}
}

// The Proton wrapper chain carries the game's exe path in its OWN argv, so a
// naive substring match reports the game as running whenever the wrappers
// exist - even after the game itself has exited. Measured on the Steam Machine
// 2026-08-03: 7 processes matched "AI.exe", exactly ONE (`ps -eo comm`) was the
// real game. These fixtures are the real lines from that box, truncated.
//
// This is what made a standalone benchmark run unrecoverable: WaitGone could
// never observe the game as gone, so every pass after the first relaunched a
// game that was already running and could only time out.
func TestProcessRunningIgnoresProtonWrapperChain(t *testing.T) {
	ps := "  87837 /home/deck/.local/share/Steam/ubuntu12_32/reaper SteamLaunch AppId=214490 -- /home/deck/.local/share/Steam/steamapps/common/SteamLinuxRuntime_sniper/_v2-entry-point --verb=waitforexitandrun -- /home/deck/.local/share/Steam/steamapps/common/Proton 10.0/proton waitforexitandrun /home/deck/.local/share/Steam/steamapps/common/Alien Isolation/AI.exe -benchmark\n" +
		"  87838 /home/deck/.local/share/Steam/steamapps/common/SteamLinuxRuntime_sniper/pressure-vessel/libexec/steam-runtime-tools-0/srt-bwrap --args 26 /usr/lib/pressure-vessel/from-host/libexec/steam-runtime-tools-0/pv-adverb -- /home/deck/.local/share/Steam/steamapps/common/Proton 10.0/proton waitforexitandrun /home/deck/.local/share/Steam/steamapps/common/Alien Isolation/AI.exe -benchmark\n" +
		"  87928 /usr/lib/pressure-vessel/from-host/libexec/steam-runtime-tools-0/pv-adverb --prefix=/usr/lib/pressure-vessel/from-host -- /home/deck/.local/share/Steam/steamapps/common/Proton 10.0/proton waitforexitandrun /home/deck/.local/share/Steam/steamapps/common/Alien Isolation/AI.exe -benchmark\n"
	if ProcessRunning(ps, "AI.exe") {
		t.Fatal("ProcessRunning = true, but only Proton wrapper processes mention the exe - the game itself has exited")
	}
}

func TestProcessRunningFindsRealGameAmongWrappers(t *testing.T) {
	// The game IS running here: the wrapper chain plus the real process. The
	// wrapper exclusion must not blind the check to the actual game.
	ps := "  87837 /home/deck/.local/share/Steam/ubuntu12_32/reaper SteamLaunch AppId=214490 -- /home/deck/.local/share/Steam/steamapps/common/Proton 10.0/proton waitforexitandrun /home/deck/.local/share/Steam/steamapps/common/Alien Isolation/AI.exe -benchmark\n" +
		"  88044 Z:\\home\\deck\\.local\\share\\Steam\\steamapps\\common\\Alien Isolation\\AI.exe -benchmark -engine_settings=BENCHMARK.TXT\n"
	if !ProcessRunning(ps, "AI.exe") {
		t.Fatal("ProcessRunning = false, but the real game process line is present alongside the wrappers")
	}
}

// StopGame must not trust steam://close. On 2026-08-03 that call returned
// success while Alien: Isolation kept running through three passes, and a
// manual `steam steam://close/214490` failed the same way - so the package
// comment's old claim that steam://close is "more reliable than pkill" is
// wrong for at least one real game. These tests pin the escalation.
func TestStopGameReportsCloseWasEnough(t *testing.T) {
	gone := false
	killed := false
	err := stopGame("214490", "AI.exe",
		func(string) error { gone = true; return nil },   // close succeeds...
		func(string, time.Duration) error { return nil }, // ...and the game really is gone
		func(string) error { killed = true; return nil },
	)
	if err != nil {
		t.Fatalf("stopGame = %v, want nil", err)
	}
	if !gone {
		t.Fatal("stopGame never asked Steam to close the game")
	}
	if killed {
		t.Fatal("stopGame escalated to kill even though the game was already gone - killing unnecessarily risks taking down unrelated processes")
	}
}

func TestStopGameEscalatesToKillWhenCloseDoesNotWork(t *testing.T) {
	killed := false
	waits := 0
	err := stopGame("214490", "AI.exe",
		func(string) error { return nil }, // close "succeeds" but does nothing
		func(string, time.Duration) error {
			waits++
			if waits == 1 {
				return errors.New("still running") // first wait: game survived close
			}
			return nil // second wait: the kill worked
		},
		func(string) error { killed = true; return nil },
	)
	if err != nil {
		t.Fatalf("stopGame = %v, want nil after a successful escalation", err)
	}
	if !killed {
		t.Fatal("stopGame did not escalate to kill after the game survived steam://close - this is the exact 2026-08-03 failure")
	}
}

func TestStopGameFailsLoudlyWhenGameSurvivesEverything(t *testing.T) {
	err := stopGame("214490", "AI.exe",
		func(string) error { return nil },
		func(string, time.Duration) error { return errors.New("still running") },
		func(string) error { return nil },
	)
	if err == nil {
		t.Fatal("stopGame = nil, but the game survived both close and kill; a caller that believes the game is gone will relaunch into an already-running game")
	}
}
