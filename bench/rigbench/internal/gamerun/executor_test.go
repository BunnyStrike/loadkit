package gamerun

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/route"
	"github.com/bunnystrike/rigbench/internal/screendetect"
	"github.com/bunnystrike/rigbench/internal/settings"
)

func TestBenchRunOptionsCarriesModals(t *testing.T) {
	sigs := map[string]screendetect.Signature{"cd": {Name: "cd", Dismiss: "btn:a"}}
	cps := map[string]screendetect.Signature{"cp": {Name: "cp"}}
	ro := benchRunOptions(ExecOptions{Modals: sigs, Checkpoints: cps})
	if ro.Modals["cd"].Dismiss != "btn:a" {
		t.Fatalf("benchRunOptions dropped Modals; got %+v", ro.Modals)
	}
	if ro.Checkpoints["cp"].Name != "cp" {
		t.Fatalf("benchRunOptions dropped Checkpoints; got %+v", ro.Checkpoints)
	}
}

func TestExpandPathResolvesPlaceholders(t *testing.T) {
	got := ExpandPath("{prefix}/drive_c/x", "/pfx", "")
	if got != "/pfx/drive_c/x" {
		t.Errorf("ExpandPath = %q", got)
	}
	got = ExpandPath("{userprofile}/AppData", "", "C:/Users/deck")
	if got != "C:/Users/deck/AppData" {
		t.Errorf("ExpandPath = %q", got)
	}
}

func TestLoadLadderReadsRungs(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "l.yaml")
	os.WriteFile(p, []byte(`
game: cyberpunk2077
rungs:
  - { ray_tracing: true,  fsr_sharpness: 0.5 }
  - { ray_tracing: false, fsr_sharpness: 0.5 }
`), 0o644)
	l, err := LoadLadder(p)
	if err != nil {
		t.Fatal(err)
	}
	if l.Game != "cyberpunk2077" || len(l.Rungs) != 2 {
		t.Fatalf("ladder = %+v", l)
	}
	if l.Rungs[0]["ray_tracing"] != true {
		t.Errorf("rung 0 = %v", l.Rungs[0])
	}
}

func TestLoadLadderRejectsEmpty(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "e.yaml")
	os.WriteFile(p, []byte("game: x\nrungs: []\n"), 0o644)
	if _, err := LoadLadder(p); err == nil {
		t.Fatal("LoadLadder() = nil for a ladder with no rungs")
	}
}

// TestExecutePassStartedFiresBeforeLaunchAttempt pins the ordering fix for
// review Finding 2: "pass_started" must fire BEFORE the launch attempt, not
// only after a successful launch+navigation, so a client reading the status
// file after the fact sees "a pass began" rather than nothing at all when the
// launch itself fails. This normalizes Execute to the ordering
// ExecuteStandalone/ExecuteFixedRoute already used (see their own
// TestExecuteStandaloneEmitsPassStartedEvent /
// TestFixedRouteEmitsStatusEventsInOrder).
//
// This sandboxed test env has no `steam` binary, so launchToMenu's
// steam.Launch call fails immediately - proving pass_started survives a
// launch failure, and that "launch"/"launcher_cleared"/"modal_dismissed"
// (which only fire after that launch succeeds) correctly do not appear.
func TestExecutePassStartedFiresBeforeLaunchAttempt(t *testing.T) {
	dir := t.TempDir()
	settingsFile := filepath.Join(dir, "settings.json")
	// Minimal valid config settings.Write accepts: an empty data[] array, and
	// an empty rung/SettingsMap below means there is nothing to resolve or
	// apply, so the write succeeds and the pass loop is actually reached.
	if err := os.WriteFile(settingsFile, []byte(`{"data": []}`), 0o644); err != nil {
		t.Fatal(err)
	}
	statusPath := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(statusPath, "run-execute-1")

	plan := Plan{
		Game:     gamerecipe.GameRecipe{ID: "teststatusgame", AppID: "999999", Passes: 1},
		Platform: gamerecipe.Platform{SettingsFile: settingsFile, ResultDir: dir, Route: "main"},
		Ladder:   Ladder{Game: "teststatusgame", Rungs: []settings.Rung{{}}},
		Routes:   map[string]route.Route{"main": {Name: "main", Steps: []route.Step{}}},
	}
	r := &rec{}
	sum, err := Execute(plan, &recDriver{r: r}, ExecOptions{ExeName: "no-such-process", Status: sw})
	if err != nil {
		t.Fatalf("Execute() error = %v", err)
	}
	foundLaunchFailure := false
	for _, f := range sum.Failures {
		if strings.Contains(f, "launch:") {
			foundLaunchFailure = true
		}
	}
	if !foundLaunchFailure {
		t.Fatalf("expected a launch failure (no `steam` binary in test env) proving the run reached the launch step; got %v", sum.Failures)
	}

	s := readStatus(t, statusPath)
	kinds := eventKinds(s)
	found := false
	for _, k := range kinds {
		if k == "pass_started" {
			found = true
		}
		if k == "launch" || k == "launcher_cleared" || k == "modal_dismissed" || k == "capture_window" {
			t.Errorf("event %q fired despite launch failing in this sandboxed env (no `steam` binary); events: %v", k, kinds)
		}
	}
	if !found {
		t.Fatalf("expected a pass_started event fired before the launch attempt; got %v", kinds)
	}
}

// TestVersionMismatch covers the pure comparison checkRouteGameVersion is
// built on: a declared route_game_version differing from what the game
// reported is a mismatch; an undeclared (empty) one never is, since not
// every recipe declares one yet.
func TestVersionMismatch(t *testing.T) {
	cases := []struct {
		name       string
		want, got  string
		mismatched bool
	}{
		{"same version", "2.31", "2.31", false},
		{"patched version", "2.31", "2.32", true},
		{"undeclared want is never a mismatch", "", "2.32", false},
		{"undeclared want, empty got, still no mismatch", "", "", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := versionMismatch(c.want, c.got); got != c.mismatched {
				t.Errorf("versionMismatch(%q, %q) = %v, want %v", c.want, c.got, got, c.mismatched)
			}
		})
	}
}
