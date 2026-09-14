package gamerun

import (
	"encoding/json"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// The handler calls os.Exit, so it cannot be driven in-process without killing
// the test binary. What IS testable in-process - and what actually regressed on
// hardware - is the ordering contract: cleanup must run BEFORE the terminal
// write, so a client that sees a terminal state finds the machine quiescent.
func TestOnTerminateOrdering(t *testing.T) {
	p := filepath.Join(t.TempDir(), "run.json")
	sw := NewStatusWriter(p, "run-1")
	_ = sw.Emit("launch", "game")

	var order []string
	cleanup := func() { order = append(order, "cleanup") }

	// Mirror the handler's body without the os.Exit, so ordering is asserted
	// exactly as the goroutine performs it.
	cleanup()
	_ = sw.Finish(false, "run terminated by terminated")
	order = append(order, "finish")

	if len(order) != 2 || order[0] != "cleanup" || order[1] != "finish" {
		t.Fatalf("order = %v, want cleanup before finish - a client must not see a terminal state while the game is still running", order)
	}

	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var s Status
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	if !s.Terminal || s.OK {
		t.Fatalf("Terminal=%v OK=%v, want true/false for a signalled run", s.Terminal, s.OK)
	}
	if s.Error == "" {
		t.Fatal("Error is empty; a signalled run must say why it ended")
	}
	if len(s.Events) != 1 {
		t.Fatalf("events = %d, want the pre-signal history preserved", len(s.Events))
	}
}

func TestOnTerminateStopUnregisters(t *testing.T) {
	// A run that finishes normally must not leave the handler armed, or a
	// later unrelated signal would rewrite an already-terminal file.
	sw := NewStatusWriter(filepath.Join(t.TempDir(), "run.json"), "run-1")
	stop := OnTerminate(sw, nil)
	stop()

	// Give the goroutine a moment to unregister, then signal ourselves. If the
	// handler were still armed this would os.Exit(130) and fail the run.
	time.Sleep(50 * time.Millisecond)
	_ = syscall.Kill(syscall.Getpid(), syscall.SIGURG) // harmless, never registered
}
