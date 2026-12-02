// This file backs `rigbench input serve`. It exists to fix the
// persistent-device requirement recorded in the findings log's "Screenshot
// capability + the persistent-device requirement" entry (2026-07-22):
// `rigbench input send` creates its virtual keyboard+gamepad pair, sends
// its steps, and destroys them on exit. Verified on hardware, that is fine
// for a single call but breaks anything that needs more than one -
// between two separate `input send` calls the pad vanishes and Cyberpunk
// 2077 throws a CONTROLLER DISCONNECTED modal, because it latches onto the
// *active* controller and treats the pad's disappearance as a real
// disconnect. A benchmark route (main menu -> Settings -> Graphics -> Run
// Benchmark -> wait -> read result) and interactive route authoring
// (operator + tool drive one step, screenshot, drive the next) both need
// ONE device held open across many separate calls.
//
// serve is the fix: it opens the device pair once, holds it open, and
// executes step lines as they arrive over a unix domain socket - see
// input_cmd.go for the client half. No build tag is needed here even
// though uinput itself is Linux-only, for the same reason input_send.go
// needs none: internal/input.NewUinput already degrades to a clear error
// on non-Linux platforms (backend_uinput_other.go), and --backend manual
// works everywhere - so this file cross-compiles for every `make
// build-all` target on its own, and simply reports uinput's absence at
// runtime rather than at build time.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/bunnystrike/rigbench/internal/input"
)

// defaultSocketPath is the unix domain socket `input serve` listens on and
// `input cmd` connects to when neither passes --socket.
const defaultSocketPath = "/tmp/rigbench-input.sock"

// staleSocketDialTimeout bounds how long listenClean waits to find out
// whether an existing socket path is a live server or a stale leftover -
// long enough to not false-positive on a slow accept, short enough that
// starting `serve` doesn't visibly hang on the common case (no server
// there at all).
const staleSocketDialTimeout = 500 * time.Millisecond

// inputServer holds ONE persistent input.Backend open across every client
// connection it accepts, for as long as the process runs. Connections are
// accepted and handled one at a time (see serve) rather than concurrently
// - the backend is a single physical device and a route's steps have a
// meaningful order, so there is no case where interleaving two clients'
// steps would ever be correct.
type inputServer struct {
	backend    input.Backend
	socketPath string
	ln         net.Listener

	stopOnce sync.Once
	stopped  chan struct{}
}

func runInputServe(args []string) int {
	fs := flag.NewFlagSet("input serve", flag.ContinueOnError)
	socketPath := fs.String("socket", defaultSocketPath, "unix domain socket path to listen on")
	backendName := fs.String("backend", "uinput", "uinput (synthesize real input, Linux only) or manual "+
		"(print what a human should do instead, every platform; also what makes this command's client/server "+
		"protocol testable without real hardware)")
	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, `usage: rigbench input serve [--socket PATH] [--backend uinput|manual]

Opens ONE keyboard+gamepad pair and holds it open for the life of this
process, listening on a unix domain socket for step lines (same syntax as
'rigbench input send' - see 'rigbench input send --help'). Use 'rigbench
input cmd' from another shell to send it steps while it runs.

Send 'rigbench input cmd quit' (or SIGINT/SIGTERM this process) to shut it
down cleanly - both tear down the virtual devices and remove the socket
file.

default socket: %s
`, defaultSocketPath)
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}

	var backend input.Backend
	var err error
	switch *backendName {
	case "uinput":
		backend, err = input.NewUinput()
	case "manual":
		backend = input.NewManual(os.Stdout)
	default:
		fmt.Fprintf(os.Stderr, "rigbench: unknown --backend %q (want uinput or manual)\n", *backendName)
		return 2
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}

	ln, err := listenClean(*socketPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		if closeErr := backend.Close(); closeErr != nil {
			fmt.Fprintln(os.Stderr, "rigbench: closing backend:", closeErr)
		}
		return 1
	}

	srv := &inputServer{backend: backend, socketPath: *socketPath, ln: ln, stopped: make(chan struct{})}

	// SIGINT/SIGTERM must tear down the virtual devices and remove the
	// socket file, not just kill the process - a leaked uinput device
	// persists until this process exits some OTHER way (see
	// backend_uinput_linux.go's Close doc comment), and a leftover socket
	// file would make the NEXT serve either refuse to start (if it were
	// mistaken for live) or, worse, a stale file blocking the exact path
	// an operator is about to reuse.
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		sig, ok := <-sigCh
		if !ok {
			return
		}
		fmt.Printf("\nrigbench: received %s, shutting down\n", sig)
		srv.shutdown()
	}()
	defer signal.Stop(sigCh)

	fmt.Printf("rigbench input serve: serving on %s (backend %s), devices held open\n", *socketPath, backend.Name())
	fmt.Println("send steps from another shell: rigbench input cmd <step...>")
	fmt.Println("shut down: rigbench input cmd quit  (or Ctrl-C this process)")

	if err := srv.serve(); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 1
	}
	return 0
}

// listenClean listens on path, first clearing away a stale socket file if
// one is found - but never a LIVE one. A socket path that already exists
// is ambiguous: it could be another `serve` actually running (stealing the
// path out from under it would leave that route silently talking to
// nothing), or a leftover file from one that didn't shut down cleanly
// (killed, crashed) - which is safe, in fact necessary, to remove so this
// call can proceed. Dialing the path is what tells the two apart: a
// leftover file with no listener refuses the connection immediately, a
// live server accepts it.
func listenClean(path string) (net.Listener, error) {
	if _, err := os.Stat(path); err == nil {
		conn, dialErr := net.DialTimeout("unix", path, staleSocketDialTimeout)
		if dialErr == nil {
			conn.Close()
			return nil, fmt.Errorf("socket %s is live - another 'rigbench input serve' is already running "+
				"(stop it first with 'rigbench input cmd --socket %s quit', or pass a different --socket)", path, path)
		}
		if rmErr := os.Remove(path); rmErr != nil {
			return nil, fmt.Errorf("removing stale socket %s: %w", path, rmErr)
		}
		fmt.Printf("rigbench: removed stale socket %s (no server was listening)\n", path)
	} else if !os.IsNotExist(err) {
		return nil, fmt.Errorf("checking socket path %s: %w", path, err)
	}

	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, fmt.Errorf("listening on %s: %w", path, err)
	}
	return ln, nil
}

// serve accepts connections one at a time until shutdown closes the
// listener. Accept's own error return is how that closure is observed -
// there is no separate "please stop looping" signal needed beyond it -
// but s.stopped is still checked first so a shutdown-caused Accept error
// (net.ErrClosed) is reported as a clean exit (nil) rather than surfaced
// to the caller as a failure.
func (s *inputServer) serve() error {
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			select {
			case <-s.stopped:
				return nil
			default:
				return fmt.Errorf("accepting connection: %w", err)
			}
		}
		s.handleConn(conn)
		select {
		case <-s.stopped:
			return nil
		default:
		}
	}
}

// handleConn reads newline-delimited lines from one client connection
// until it disconnects (the normal case: `input cmd` sends one line and
// closes) or sends "quit". Each line is one or more space-separated steps,
// the same syntax `rigbench input send` takes as separate arguments.
func (s *inputServer) handleConn(conn net.Conn) {
	defer conn.Close()
	sc := bufio.NewScanner(conn)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if line == "quit" {
			fmt.Fprintln(conn, "ok: shutting down")
			fmt.Println("rigbench: received quit, shutting down")
			s.shutdown()
			return
		}
		s.executeLine(conn, line)
	}
}

// executeLine parses and runs one line's worth of steps against the held-
// open backend, then writes a single-line ack back to conn. A step name
// this build's parser doesn't recognise (or a malformed duration/value)
// rejects only THIS line - reported with the same "valid names" detail
// ParseStep already produces for `input send` - and the device stays open
// for the next line. One bad line must never kill an authoring session or
// a route mid-flight.
func (s *inputServer) executeLine(conn net.Conn, line string) {
	steps, err := input.ParseSteps(strings.Fields(line))
	if err != nil {
		fmt.Fprintf(conn, "error: %v\n", err)
		fmt.Printf("rigbench: rejected %q: %v\n", line, err)
		return
	}
	for i, st := range steps {
		fmt.Printf("[%d/%d] %s\n", i+1, len(steps), st.Describe())
		if err := st.Execute(s.backend); err != nil {
			fmt.Fprintf(conn, "error: step %d (%s) failed: %v\n", i+1, st.Raw(), err)
			fmt.Printf("rigbench: step %d (%s) failed: %v\n", i+1, st.Raw(), err)
			return
		}
	}
	fmt.Fprintf(conn, "ok: executed %d step(s)\n", len(steps))
}

// shutdown tears down the virtual devices and removes the socket file
// exactly once, however it was triggered (a "quit" line or a caught
// signal - both call this). sync.Once makes it safe for both to race: a
// SIGTERM arriving in the same instant as a "quit" command must not double-
// close the backend or attempt to remove an already-removed socket file.
func (s *inputServer) shutdown() {
	s.stopOnce.Do(func() {
		close(s.stopped)
		if err := s.ln.Close(); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench: closing listener:", err)
		}
		if err := s.backend.Close(); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench: closing backend:", err)
		}
		if err := os.Remove(s.socketPath); err != nil && !os.IsNotExist(err) {
			fmt.Fprintln(os.Stderr, "rigbench: removing socket:", err)
		}
		fmt.Println("rigbench: devices closed, socket removed")
	})
}
