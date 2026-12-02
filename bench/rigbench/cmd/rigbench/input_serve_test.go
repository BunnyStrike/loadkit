// Tests for the client/server protocol input_serve.go/input_cmd.go
// implement. The step-line PARSER (internal/input.ParseSteps) already has
// its own tests and is not duplicated here - these exercise the socket
// protocol itself: connect, send, ack, quit, stale-socket cleanup, and the
// live-socket refusal. Every server here runs with --backend manual, so
// none of this needs real uinput hardware (which does not exist on the Mac
// this was written on) - see this file's final comment block for what
// still needs on-hardware verification.
package main

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// testSocketPath returns a fresh, short-enough path for a unix domain
// socket, cleaned up when the test ends. t.TempDir() alone is NOT good
// enough here - it embeds the (often long) test name, and a unix socket
// path is capped at ~104 bytes on macOS (sun_path); this repo's own dev
// machine is a Mac (see CLAUDE.md's fleet), so a path built the naive way
// intermittently overflows that limit with "bind: invalid argument".
// Rooting directly under /tmp instead of TMPDIR (which on macOS is a much
// longer /var/folders/... path) keeps every path here well under the cap.
func testSocketPath(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "rb-in-")
	if err != nil {
		t.Fatalf("creating short temp dir for a socket path: %v", err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return filepath.Join(dir, "s.sock")
}

// startTestServer runs `rigbench input serve --backend manual` against
// socketPath in a background goroutine and blocks until it is actually
// accepting connections (or fails the test after a timeout) - a test that
// raced ahead and dialed before Listen returned would be flaky for reasons
// that have nothing to do with the behavior under test. It returns the
// channel runInputServe's exit code will arrive on once the server shuts
// down, so callers that trigger a shutdown (quit or Close) can wait for it
// to actually finish before the test (and its t.TempDir cleanup) proceeds.
func startTestServer(t *testing.T, socketPath string) <-chan int {
	t.Helper()
	done := make(chan int, 1)
	go func() {
		done <- runInputServe([]string{"--socket", socketPath, "--backend", "manual"})
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("unix", socketPath, 50*time.Millisecond)
		if err == nil {
			conn.Close()
			return done
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("server never started listening on %s", socketPath)
	return nil
}

// sendRaw dials socketPath directly (bypassing runInputCmd) and returns
// the server's exact single-line reply, so protocol-level assertions
// aren't laundered through runInputCmd's own stdout formatting.
func sendRaw(t *testing.T, socketPath, line string) string {
	t.Helper()
	conn, err := net.DialTimeout("unix", socketPath, 2*time.Second)
	if err != nil {
		t.Fatalf("dialing %s: %v", socketPath, err)
	}
	defer conn.Close()

	if _, err := conn.Write([]byte(line + "\n")); err != nil {
		t.Fatalf("writing %q: %v", line, err)
	}
	buf := make([]byte, 4096)
	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	n, err := conn.Read(buf)
	if err != nil {
		t.Fatalf("reading reply to %q: %v", line, err)
	}
	return strings.TrimRight(string(buf[:n]), "\n")
}

// mustStopTestServer sends "quit" and waits for the server goroutine to
// actually return, so nothing outlives the test.
func mustStopTestServer(t *testing.T, socketPath string, done <-chan int) {
	t.Helper()
	reply := sendRaw(t, socketPath, "quit")
	if reply != "ok: shutting down" {
		t.Errorf("quit reply = %q, want %q", reply, "ok: shutting down")
	}
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("runInputServe() exit code after quit = %d, want 0", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("server did not shut down within 2s of 'quit'")
	}
	if _, err := os.Stat(socketPath); !os.IsNotExist(err) {
		t.Errorf("socket file %s still exists after shutdown (err=%v)", socketPath, err)
	}
}

func TestInputServeCmdRoundTrip(t *testing.T) {
	socketPath := testSocketPath(t)
	done := startTestServer(t, socketPath)

	got := sendRaw(t, socketPath, "btn:a")
	if got != "ok: executed 1 step(s)" {
		t.Errorf("reply = %q, want %q", got, "ok: executed 1 step(s)")
	}

	got = sendRaw(t, socketPath, "btn:ddown wait:1 key:enter")
	if got != "ok: executed 3 step(s)" {
		t.Errorf("reply = %q, want %q", got, "ok: executed 3 step(s)")
	}

	mustStopTestServer(t, socketPath, done)
}

// TestInputServeCLIRoundTrip exercises runInputCmd itself (not just the
// raw socket), since that is what an operator actually types - it must
// exit 0 on a good step and print an "ok:" line.
func TestInputServeCLIRoundTrip(t *testing.T) {
	socketPath := testSocketPath(t)
	done := startTestServer(t, socketPath)

	if code := runInputCmd([]string{"--socket", socketPath, "btn:a"}); code != 0 {
		t.Errorf("runInputCmd(btn:a) = %d, want 0", code)
	}

	if code := runInputCmd([]string{"--socket", socketPath, "quit"}); code != 0 {
		t.Errorf("runInputCmd(quit) = %d, want 0", code)
	}
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("runInputServe() exit code after quit = %d, want 0", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("server did not shut down within 2s of 'quit'")
	}
}

// TestInputCmdNoServerFailsCleanly is the "cmd with no server errors
// cleanly" contract: a socket path nothing is listening on must produce a
// non-zero exit and an actionable stderr message, not a hang or a panic.
func TestInputCmdNoServerFailsCleanly(t *testing.T) {
	socketPath := testSocketPath(t)
	if code := runInputCmd([]string{"--socket", socketPath, "btn:a"}); code == 0 {
		t.Error("runInputCmd() = 0 with no server running, want non-zero")
	}
}

// TestInputServeBadStepIsRejectedButSessionSurvives is the load-bearing
// authoring-session guarantee from the spec: one malformed line must
// report an error and NOT kill the server or drop the device - the next
// line still executes normally.
func TestInputServeBadStepIsRejectedButSessionSurvives(t *testing.T) {
	socketPath := testSocketPath(t)
	done := startTestServer(t, socketPath)

	got := sendRaw(t, socketPath, "btn:nonexistent-button")
	if !strings.HasPrefix(got, "error:") {
		t.Fatalf("reply to a bad step = %q, want it to start with \"error:\"", got)
	}
	if !strings.Contains(got, "valid names") {
		t.Errorf("reply %q does not list valid names", got)
	}

	// The server, and the device it holds, must still be alive.
	got = sendRaw(t, socketPath, "btn:a")
	if got != "ok: executed 1 step(s)" {
		t.Errorf("reply after a bad line = %q, want %q (session should survive one bad line)", got, "ok: executed 1 step(s)")
	}

	// runInputCmd's exit code must also reflect the server-reported error,
	// not just the raw socket reply string.
	if code := runInputCmd([]string{"--socket", socketPath, "btn:also-bad"}); code == 0 {
		t.Error("runInputCmd() = 0 for a step the server rejected, want non-zero")
	}

	mustStopTestServer(t, socketPath, done)
}

// TestInputServeCleansUpStaleSocket is the "leftover socket file with no
// listener is cleaned up on the next serve" contract. It fakes a stale
// socket the way a crashed (kill -9'd) serve would leave one: a real unix
// listener whose file is deliberately left behind on Close (SetUnlinkOnClose
// (false)) rather than the normal auto-remove a graceful net.Listen close
// performs - so what remains is a socket-shaped file with nothing behind it,
// exactly the state listenClean must detect and remove.
func TestInputServeCleansUpStaleSocket(t *testing.T) {
	socketPath := testSocketPath(t)

	ln, err := net.Listen("unix", socketPath)
	if err != nil {
		t.Fatalf("creating fake-stale listener: %v", err)
	}
	if ul, ok := ln.(*net.UnixListener); ok {
		ul.SetUnlinkOnClose(false)
	} else {
		t.Fatalf("listener is %T, want *net.UnixListener", ln)
	}
	if err := ln.Close(); err != nil {
		t.Fatalf("closing fake-stale listener: %v", err)
	}
	if _, err := os.Stat(socketPath); err != nil {
		t.Fatalf("stale socket file %s missing before test even starts: %v", socketPath, err)
	}

	done := startTestServer(t, socketPath) // must clean up the stale file and start listening for real
	got := sendRaw(t, socketPath, "btn:a")
	if got != "ok: executed 1 step(s)" {
		t.Errorf("reply = %q, want %q", got, "ok: executed 1 step(s)")
	}
	mustStopTestServer(t, socketPath, done)
}

// TestInputServeRefusesWhenSocketIsLive is the other half of the stale-vs-
// live distinction: a socket a real server is currently listening on must
// NOT be stolen out from under it - that would silently break a route or
// authoring session already in progress.
func TestInputServeRefusesWhenSocketIsLive(t *testing.T) {
	socketPath := testSocketPath(t)
	done := startTestServer(t, socketPath)

	code := runInputServe([]string{"--socket", socketPath, "--backend", "manual"})
	if code == 0 {
		t.Error("runInputServe() = 0 starting a second serve on a LIVE socket, want non-zero (refused)")
	}

	// The first server must be completely unaffected by the refused
	// second attempt.
	got := sendRaw(t, socketPath, "btn:a")
	if got != "ok: executed 1 step(s)" {
		t.Errorf("first server's reply after a refused second serve = %q, want %q", got, "ok: executed 1 step(s)")
	}
	mustStopTestServer(t, socketPath, done)
}

// What this file does NOT and cannot prove, run on this Mac: the real
// uinput backend. There is no /dev/uinput here. The on-hardware
// verification this unblocks is: run `rigbench input serve` on the
// Steam Machine, then several `rigbench input cmd <step>` calls from
// another shell with a gamescopectl screenshot between each, and confirm
// no "CONTROLLER DISCONNECTED" modal ever appears in Cyberpunk 2077 - the
// exact failure `input send`'s per-call teardown reproduced (the findings log,
// 2026-07-22).
