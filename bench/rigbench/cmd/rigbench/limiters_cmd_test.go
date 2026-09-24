package main

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerun"

	"github.com/bunnystrike/rigbench/internal/gamerecipe"
	"github.com/bunnystrike/rigbench/internal/limiters"
)

func alienLike() (gamerecipe.GameRecipe, gamerecipe.Platform) {
	return gamerecipe.GameRecipe{ID: "alien-isolation", Limiters: gamerecipe.Limiters{GameSettings: map[string]string{"Vertical Sync": "Off"}}},
		gamerecipe.Platform{RunMode: "proton"}
}

func TestLiftLimitersWritesDXVKAndReturnsTheGameOverrides(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	r, p := alienLike()
	got, restore, err := liftLimiters(r, p, dir, store, "run-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got.TriggerOverrides["Vertical Sync"] != "Off" || !got.GameLevel {
		t.Fatalf("game overrides missing: %+v", got)
	}
	if len(got.Labels) != 2 {
		t.Fatalf("want game + dxvk labels, got %v", got.Labels)
	}
	if _, err := os.Stat(filepath.Join(dir, "dxvk.conf")); err != nil {
		t.Fatal("dxvk.conf not written")
	}
	restore()
	if _, err := os.Stat(filepath.Join(dir, "dxvk.conf")); !os.IsNotExist(err) {
		t.Fatal("dxvk.conf not removed on restore")
	}
	if _, err := os.Stat(limiters.JournalPath(store)); !os.IsNotExist(err) {
		t.Fatal("journal left behind")
	}
}

func TestLiftLimitersWritesNoDXVKForANativeGame(t *testing.T) {
	dir := t.TempDir()
	r, _ := alienLike()
	got, restore, err := liftLimiters(r, gamerecipe.Platform{RunMode: "native"}, dir, filepath.Join(dir, "index.sqlite"), "run-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer restore()
	if len(got.Labels) != 1 {
		t.Fatalf("want only the game label, got %v", got.Labels)
	}
	if _, err := os.Stat(filepath.Join(dir, "dxvk.conf")); !os.IsNotExist(err) {
		t.Fatal("wrote dxvk.conf for a native game")
	}
}

func TestRestoreLimitersResolvesALeftoverJournal(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	p := filepath.Join(dir, "dxvk.conf")
	if err := limiters.Apply(limiters.JournalPath(store), "crashed-run", []limiters.Override{{Label: "dxvk: syncInterval", Path: p, Content: []byte("x")}}); err != nil {
		t.Fatal(err)
	}
	if err := restoreLimiters(limiters.JournalPath(store), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatal("leftover override not removed")
	}
}

func TestLimitersRestoreCommand(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	p := filepath.Join(dir, "dxvk.conf")
	if err := limiters.Apply(limiters.JournalPath(store), "r", []limiters.Override{{Label: "l", Path: p, Content: []byte("x")}}); err != nil {
		t.Fatal(err)
	}
	if code := runLimiters([]string{"restore", "--store", store}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatal("not restored")
	}
}

// captureOutput runs f with stdout and stderr redirected, returning what each received.
func captureOutput(t *testing.T, f func()) (stdout, stderr string) {
	t.Helper()
	oldOut, oldErr := os.Stdout, os.Stderr
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	errR, errW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout, os.Stderr = outW, errW
	defer func() { os.Stdout, os.Stderr = oldOut, oldErr }()
	outC := make(chan []byte)
	errC := make(chan []byte)
	go func() { b, _ := io.ReadAll(outR); outC <- b }()
	go func() { b, _ := io.ReadAll(errR); errC <- b }()
	f()
	_ = outW.Close()
	_ = errW.Close()
	return string(<-outC), string(<-errC)
}

// A corrupt journal: plain restore fails and says how to recover; --discard deletes it without
// restoring, says what it removed, and exits 0.
func TestLimitersRestoreDiscardRemovesACorruptJournal(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	j := limiters.JournalPath(store)
	if err := os.WriteFile(j, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	var code int
	_, stderr := captureOutput(t, func() { code = runLimiters([]string{"restore", "--store", store}) })
	if code != 1 || !strings.Contains(stderr, j) || !strings.Contains(stderr, "--discard") {
		t.Fatalf("plain restore of a corrupt journal: exit %d, stderr %q", code, stderr)
	}
	stdout, _ := captureOutput(t, func() { code = runLimiters([]string{"restore", "--discard", "--store", store}) })
	if code != 0 {
		t.Fatalf("--discard exit %d", code)
	}
	if !strings.Contains(stdout, j) {
		t.Fatalf("--discard must say what it removed; stdout %q", stdout)
	}
	if _, err := os.Stat(j); !os.IsNotExist(err) {
		t.Fatal("journal not removed by --discard")
	}
}

// When Apply fails after the journal may already be on disk, liftLimiters must resolve the journal
// before returning, so nothing is left for the next run to trip over.
func TestLiftLimitersRestoresWhenApplyFails(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	missingInstall := filepath.Join(dir, "not-installed") // dxvk.conf can't be written here
	r, p := alienLike()
	_, _, err := liftLimiters(r, p, missingInstall, store, "run-1", nil)
	if err == nil {
		t.Fatal("want an error writing dxvk.conf into a missing folder")
	}
	if _, serr := os.Stat(limiters.JournalPath(store)); !os.IsNotExist(serr) {
		t.Fatal("journal left behind after a failed Apply")
	}
}

// The restore func liftLimiters returns runs its restore exactly once, even when the signal
// handler and the normal exit path race to call it.
func TestLiftLimitersRestoreRunsOnceUnderConcurrentCalls(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "index.sqlite")
	statusPath := filepath.Join(dir, "status.json")
	sw := gamerun.NewStatusWriter(statusPath, "run-1")
	r, p := alienLike()
	_, restore, err := liftLimiters(r, p, dir, store, "run-1", sw)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); restore() }()
	}
	wg.Wait()
	s := readStatusFile(t, statusPath)
	n := 0
	for _, e := range s.Events {
		if strings.HasPrefix(e.Kind, "limiter_restore") {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("want exactly one restore event, got %d: %+v", n, s.Events)
	}
}

// On a signal, the limiters go back BEFORE the game is stopped: DXVK reads dxvk.conf only at game
// start, and StopGame can block long enough for the service manager to SIGKILL us.
func TestTerminateCleanupRestoresBeforeStoppingTheGame(t *testing.T) {
	var order []string
	terminateCleanup(func() { order = append(order, "restore") }, func() { order = append(order, "stop") })()
	if strings.Join(order, ",") != "restore,stop" {
		t.Fatalf("order %v", order)
	}
}

// On the success path the restore events must land before the terminal status write, since a
// reader stops reading at terminal.
func TestFinishStandaloneRestoresBeforeTheTerminalWrite(t *testing.T) {
	dir := t.TempDir()
	statusPath := filepath.Join(dir, "status.json")
	sw := gamerun.NewStatusWriter(statusPath, "run-1")
	terminalAtRestore := true
	finishStandalone(sw, gamerun.Summary{}, func() {
		sw.Emit("limiter_restored", "x")
		raw, _ := os.ReadFile(statusPath)
		var s gamerun.Status
		_ = json.Unmarshal(raw, &s)
		terminalAtRestore = s.Terminal
	})
	if terminalAtRestore {
		t.Fatal("status was already terminal when the limiters were restored")
	}
	if s := readStatusFile(t, statusPath); !s.Terminal || !s.OK {
		t.Fatalf("want terminal ok, got %+v", s)
	}
}
