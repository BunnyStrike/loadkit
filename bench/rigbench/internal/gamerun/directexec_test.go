package gamerun

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/settings"
)

// writeStub writes an executable /bin/sh script - the "stub binary" of spec §8.3.
func writeStub(t *testing.T, dir, body string) string {
	t.Helper()
	p := filepath.Join(dir, "stub.sh")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

// directPlan builds a superbench-shaped plan: trigger superbench.cfg from its
// template, result glob superbench_*.csv, one rung, `passes` passes.
func directPlan(t *testing.T, installDir, execPath string, passes int) StandalonePlan {
	t.Helper()
	tmpl := filepath.Join(installDir, "superbench.cfg.template")
	if err := os.WriteFile(tmpl, []byte("resolution=1920x1080\npreset=medium\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return StandalonePlan{
		Game: gamerecipe.GameRecipe{
			ID: "superbench", Passes: passes, LaunchArgs: []string{"--benchmark"},
			SettingsMap: map[string]string{"resolution": "resolution", "preset": "preset"},
		},
		Platform: gamerecipe.Platform{
			TriggerFile: "superbench.cfg", TemplateFile: "superbench.cfg.template",
			ResultGlob: "superbench_*.csv", ProcessName: "stub.sh", ExecPath: execPath,
		},
		Ladder:     Ladder{Game: "superbench", Rungs: []settings.Rung{{"resolution": "1280x800", "preset": "low"}}},
		InstallDir: installDir,
		ExecPath:   execPath,
	}
}

func TestReasonLinePrefersTheContractLine(t *testing.T) {
	got := reasonLine("warming up\nsuperbench: config: unknown key fps\nERROR: 1 RID allocations leaked at exit\n")
	if got != "superbench: config: unknown key fps" {
		t.Errorf("reasonLine = %q", got)
	}
	if got := reasonLine("plain failure\n\n"); got != "plain failure" {
		t.Errorf("reasonLine without a contract line = %q", got)
	}
}

func TestRunDirectReportsExitCodeAndReason(t *testing.T) {
	dir := t.TempDir()
	stub := writeStub(t, dir, `echo "superbench: resolution not applied: requested 1x1, applied 800x600" >&2
echo "ERROR: leaked at exit" >&2
exit 3`)
	res, err := RunDirect(stub, nil, dir, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if res.ExitCode != 3 || res.TimedOut || !strings.Contains(res.Stderr, "resolution not applied") {
		t.Errorf("RunDirect = %+v", res)
	}
}

func TestRunDirectKillsAtTheDeadline(t *testing.T) {
	dir := t.TempDir()
	stub := writeStub(t, dir, "exec sleep 30")
	start := time.Now()
	res, err := RunDirect(stub, nil, dir, 300*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	if !res.TimedOut {
		t.Errorf("RunDirect = %+v, want TimedOut", res)
	}
	if time.Since(start) > 10*time.Second {
		t.Errorf("timeout took %s - the process was not killed promptly", time.Since(start))
	}
}

func TestExecuteStandaloneDirectImportsEachPass(t *testing.T) {
	dir := t.TempDir()
	// Proves the trigger was written BEFORE launch, then writes a unique result.
	stub := writeStub(t, dir, `grep -q '^resolution=1280x800$' superbench.cfg || exit 2
printf 'result' > "superbench_$$.csv"
exit 0`)
	statusPath := filepath.Join(dir, "status.json")
	sw := NewStatusWriter(statusPath, "run-direct-1")
	var got []string
	sum, err := ExecuteStandalone(directPlan(t, dir, stub, 2), StandaloneOptions{
		ExeName: "stub.sh", Status: sw, BenchTimeout: time.Minute,
		OnPass: func(_, _ int, f string) error { got = append(got, f); return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	if sum.Passes != 2 || len(sum.Failures) != 0 {
		t.Fatalf("summary = %+v", sum)
	}
	if len(got) != 2 || got[0] == got[1] {
		t.Errorf("OnPass files = %v, want two distinct results", got)
	}
	want := []string{"pass_started", "launch", "capture_window", "pass_started", "launch", "capture_window"}
	if kinds := eventKinds(readStatus(t, statusPath)); !reflect.DeepEqual(kinds, want) {
		t.Errorf("events = %v, want %v (same events as the Steam path)", kinds, want)
	}
	if _, err := os.Stat(filepath.Join(dir, "superbench.cfg")); !os.IsNotExist(err) {
		t.Error("trigger file left armed after the run")
	}
}

func TestExecuteStandaloneDirectNonZeroExitFailsImmediately(t *testing.T) {
	dir := t.TempDir()
	stub := writeStub(t, dir, `echo "superbench: resolution not applied: requested 1280x800, applied 3840x2160" >&2
exit 3`)
	called := false
	start := time.Now()
	sum, _ := ExecuteStandalone(directPlan(t, dir, stub, 1), StandaloneOptions{
		ExeName: "stub.sh", BenchTimeout: time.Minute,
		OnPass: func(int, int, string) error { called = true; return nil },
	})
	if called || sum.Passes != 0 || len(sum.Failures) != 1 {
		t.Fatalf("summary = %+v, OnPass called = %v", sum, called)
	}
	if f := sum.Failures[0]; !strings.Contains(f, "exit 3") || !strings.Contains(f, "resolution not applied") {
		t.Errorf("failure = %q, want the exit code and the harness's reason", f)
	}
	if time.Since(start) > 10*time.Second {
		t.Errorf("took %s - a non-zero exit must not wait for a result glob", time.Since(start))
	}
}

func TestExecuteStandaloneDirectTimeoutIsAFailure(t *testing.T) {
	dir := t.TempDir()
	stub := writeStub(t, dir, "exec sleep 30")
	sum, _ := ExecuteStandalone(directPlan(t, dir, stub, 1), StandaloneOptions{ExeName: "stub.sh", BenchTimeout: 300 * time.Millisecond})
	if len(sum.Failures) != 1 || !strings.Contains(sum.Failures[0], "timed out") {
		t.Errorf("failures = %v", sum.Failures)
	}
}

func TestExecuteStandaloneDirectExitZeroWithoutResultIsAFailure(t *testing.T) {
	dir := t.TempDir()
	stub := writeStub(t, dir, "exit 0")
	sum, _ := ExecuteStandalone(directPlan(t, dir, stub, 1), StandaloneOptions{ExeName: "stub.sh", BenchTimeout: time.Minute})
	if len(sum.Failures) != 1 || !strings.Contains(sum.Failures[0], "no new result") {
		t.Errorf("failures = %v", sum.Failures)
	}
}

func TestExecuteStandaloneDirectPassesRecipeArgsAndDir(t *testing.T) {
	dir := t.TempDir()
	var gotPath, gotDir string
	var gotArgs []string
	fake := func(path string, args []string, d string, _ time.Duration) (DirectResult, error) {
		gotPath, gotArgs, gotDir = path, args, d
		return DirectResult{}, os.WriteFile(filepath.Join(d, "superbench_1.csv"), []byte("r"), 0o644)
	}
	plan := directPlan(t, dir, "/opt/superbench/superbench.x86_64", 1)
	sum, _ := ExecuteStandalone(plan, StandaloneOptions{ExeName: "x", Direct: fake, BenchTimeout: time.Minute,
		OnPass: func(int, int, string) error { return nil }})
	if sum.Passes != 1 {
		t.Fatalf("summary = %+v", sum)
	}
	if gotPath != "/opt/superbench/superbench.x86_64" || !reflect.DeepEqual(gotArgs, []string{"--benchmark"}) || gotDir != dir {
		t.Errorf("runner got path=%q args=%v dir=%q", gotPath, gotArgs, gotDir)
	}
}
