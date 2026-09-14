package gamerun

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/settings"
)

// eventKinds is the shared helper the status-emission tests in this file and
// fixedroute_test.go use to pull just the Kind out of a read-back Status's
// Events, for mustOrder/count assertions.
func eventKinds(s Status) []string {
	kinds := make([]string, len(s.Events))
	for i, e := range s.Events {
		kinds[i] = e.Kind
	}
	return kinds
}

func TestStandaloneTriggerPath(t *testing.T) {
	// The trigger file is written INTO the resolved install dir, named by the
	// platform's TriggerFile.
	got := standaloneTriggerPath("/games/Alien Isolation", "BENCHMARK.TXT")
	if got != filepath.Join("/games/Alien Isolation", "BENCHMARK.TXT") {
		t.Errorf("standaloneTriggerPath = %q", got)
	}
}

func TestStandaloneTemplatePath(t *testing.T) {
	got := standaloneTemplatePath("/games/Alien Isolation", "BENCHMARK_TEMPLATE.TXT")
	if got != filepath.Join("/games/Alien Isolation", "BENCHMARK_TEMPLATE.TXT") {
		t.Errorf("standaloneTemplatePath = %q", got)
	}
}

// TestStandaloneNeedsTriggerFileBased proves a platform declaring either a
// template or a trigger file needs the write (Alien: Isolation-style).
func TestStandaloneNeedsTriggerFileBased(t *testing.T) {
	cases := []struct {
		name string
		plat gamerecipe.Platform
		want bool
	}{
		{"both set", gamerecipe.Platform{TemplateFile: "BENCHMARK_TEMPLATE.TXT", TriggerFile: "BENCHMARK.TXT"}, true},
		{"template only", gamerecipe.Platform{TemplateFile: "BENCHMARK_TEMPLATE.TXT"}, true},
		{"trigger only", gamerecipe.Platform{TriggerFile: "BENCHMARK.TXT"}, true},
		{"neither (launch-arg-only)", gamerecipe.Platform{}, false},
	}
	for _, c := range cases {
		if got := standaloneNeedsTrigger(c.plat); got != c.want {
			t.Errorf("%s: standaloneNeedsTrigger = %v, want %v", c.name, got, c.want)
		}
	}
}

// TestExecuteStandaloneSkipsWriteWhenLaunchArgOnly proves ExecuteStandalone
// does NOT attempt a settings.WriteKeyValue write for a launch-arg-only game
// (Portal 2-style: no TemplateFile/TriggerFile). If the write were attempted,
// it would fail loudly (empty TemplateFile resolves to a nonexistent
// "<installDir>" path, which os.ReadFile cannot open) and record a
// "rung 0 settings:" failure, and the run would `continue` past the pass
// loop without ever reaching steam.Launch. Instead we assert the run gets
// PAST the write step: the recorded failure (steam.Launch inevitably fails
// in this sandboxed test env - there is no `steam` binary) is a "launch:"
// failure, not a "settings:" one, proving the trigger write was skipped.
func TestExecuteStandaloneSkipsWriteWhenLaunchArgOnly(t *testing.T) {
	installDir := t.TempDir()
	plan := StandalonePlan{
		Game: gamerecipe.GameRecipe{
			ID:         "portal2",
			AppID:      "620",
			Passes:     1,
			LaunchArgs: []string{"+timedemo", "benchdemo"},
		},
		// No TemplateFile/TriggerFile: launch-arg-only, nothing to write.
		Platform:   gamerecipe.Platform{ResultGlob: "console.log", ProcessName: "portal2_linux"},
		Ladder:     Ladder{Game: "portal2", Rungs: []settings.Rung{{}}},
		InstallDir: installDir,
	}
	sum, err := ExecuteStandalone(plan, StandaloneOptions{
		ExeName:      "portal2_linux",
		BenchTimeout: 50 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("ExecuteStandalone() error = %v", err)
	}
	if sum.Rungs != 1 {
		t.Fatalf("sum.Rungs = %d, want 1", sum.Rungs)
	}
	for _, f := range sum.Failures {
		if strings.Contains(f, "settings:") {
			t.Fatalf("ExecuteStandalone attempted a settings write for a launch-arg-only game: %v", sum.Failures)
		}
	}
	// Sandboxed test env has no `steam` binary, so the launch itself fails -
	// proving the run got PAST the (skipped) write step and reached the
	// launch/OnPass path, not that nothing happened.
	foundLaunchFailure := false
	for _, f := range sum.Failures {
		if strings.Contains(f, "launch:") {
			foundLaunchFailure = true
		}
	}
	if !foundLaunchFailure {
		t.Fatalf("expected a launch failure (no `steam` binary in test env) proving the run reached the launch step; got %v", sum.Failures)
	}
}

// TestExecuteStandaloneEmitsPassStartedEvent proves the standalone path (the
// recipe kind the Loadkit Layer-1 spec designates as shippable to end users)
// actually writes to a wired-in Status: "pass_started" fires unconditionally
// at the top of the pass loop, genuinely reached even though this sandboxed
// test env has no `steam` binary and every launch attempt below it fails. It
// deliberately does NOT assert "launch"/"capture_window" fire, since those
// only occur after a launch that actually succeeds - inventing them here
// would test something that cannot happen in this environment.
func TestExecuteStandaloneEmitsPassStartedEvent(t *testing.T) {
	installDir := t.TempDir()
	statusPath := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(statusPath, "run-standalone-1")
	plan := StandalonePlan{
		Game: gamerecipe.GameRecipe{
			ID:         "portal2",
			AppID:      "620",
			Passes:     1,
			LaunchArgs: []string{"+timedemo", "benchdemo"},
		},
		Platform:   gamerecipe.Platform{ResultGlob: "console.log", ProcessName: "portal2_linux"},
		Ladder:     Ladder{Game: "portal2", Rungs: []settings.Rung{{}}},
		InstallDir: installDir,
	}
	if _, err := ExecuteStandalone(plan, StandaloneOptions{
		ExeName:      "portal2_linux",
		BenchTimeout: 50 * time.Millisecond,
		Status:       sw,
	}); err != nil {
		t.Fatalf("ExecuteStandalone() error = %v", err)
	}

	s := readStatus(t, statusPath)
	kinds := eventKinds(s)
	found := false
	for _, k := range kinds {
		if k == "pass_started" {
			found = true
		}
		if k == "launch" || k == "capture_window" {
			t.Errorf("event %q fired despite launch failing in this sandboxed env (no `steam` binary); events: %v", k, kinds)
		}
	}
	if !found {
		t.Fatalf("expected a pass_started event; got %v", kinds)
	}
}

// TestExecuteStandaloneNilStatusIsSafe proves a nil Status (the default,
// whenever --status-file is not passed) does not panic anywhere in this
// executor's real call sites - every Emit call here must tolerate it, per the
// nil-receiver contract in status.go.
func TestExecuteStandaloneNilStatusIsSafe(t *testing.T) {
	installDir := t.TempDir()
	plan := StandalonePlan{
		Game: gamerecipe.GameRecipe{
			ID:         "portal2",
			AppID:      "620",
			Passes:     1,
			LaunchArgs: []string{"+timedemo", "benchdemo"},
		},
		Platform:   gamerecipe.Platform{ResultGlob: "console.log", ProcessName: "portal2_linux"},
		Ladder:     Ladder{Game: "portal2", Rungs: []settings.Rung{{}}},
		InstallDir: installDir,
	}
	// Status is deliberately left unset (nil): this must not panic.
	if _, err := ExecuteStandalone(plan, StandaloneOptions{
		ExeName:      "portal2_linux",
		BenchTimeout: 50 * time.Millisecond,
	}); err != nil {
		t.Fatalf("ExecuteStandalone() error = %v", err)
	}
}
