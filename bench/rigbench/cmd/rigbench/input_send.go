// This file backs `rigbench input send`. Unlike input-selftest
// (selftest_linux.go / selftest_other.go), it needs no build-tagged split:
// internal/input.NewUinput already degrades to a clear error on non-Linux
// platforms (backend_uinput_other.go), and --backend manual works
// everywhere, so this one file cross-compiles for every `make build-all`
// target on its own.
//
// This exists for two reasons (see the spec this was built from,
// 2026-07-22): proving a real game reacts to uinput's synthetic events
// (rather than a compositor silently filtering them), and giving route
// authoring a way to try steps interactively - you cannot script a menu
// route without a way to run one step at a time and see what happened.
package main

import (
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/bunnystrike/rigbench/internal/input"
)

// runInput dispatches `rigbench input <subcommand>`. send is one-shot
// (creates a device, runs steps, destroys it); serve/cmd are the
// persistent-device pair (input_serve.go/input_cmd.go) - one process holds
// the device open, others send it steps - needed because send's per-call
// teardown makes a real route (or interactive authoring) trip a
// CONTROLLER DISCONNECTED modal between calls (see input_serve.go's
// package doc, and the findings log's 2026-07-22 persistent-device entry).
func runInput(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: rigbench input <send|serve|cmd> ... (see 'rigbench input <subcommand> --help')")
		return 2
	}
	switch args[0] {
	case "send":
		return runInputSend(args[1:])
	case "serve":
		return runInputServe(args[1:])
	case "cmd":
		return runInputCmd(args[1:])
	default:
		fmt.Fprintf(os.Stderr, "rigbench: unknown input subcommand %q (want: send, serve, or cmd)\n", args[0])
		return 2
	}
}

func runInputSend(args []string) int {
	fs := flag.NewFlagSet("input send", flag.ContinueOnError)
	delayMs := fs.Int("delay", 2000, "milliseconds to wait, after opening the backend and before the first step, "+
		"for focus to settle (this runs over SSH - give yourself a moment) and for the device to be enumerated")
	backendName := fs.String("backend", "uinput", "uinput (synthesize real input, Linux only) or manual "+
		"(print what a human should do instead, every platform)")
	fs.Usage = func() {
		fmt.Fprint(os.Stderr, `usage: rigbench input send [--delay ms] [--backend uinput|manual] <step> [step...]

step syntax:
  key:<name>[:holdMs]          press+release a keyboard key (default hold `+fmt.Sprint(input.DefaultHoldMs)+`ms)
  btn:<name>[:holdMs]          press+release a gamepad button
  axis:<name>:<value>:holdMs   move a stick axis to value (-1.0..1.0), hold, return to neutral
  chord:<name>+<name>[+...]    hold each key in order, brief hold, release in reverse order
  wait:ms                      do nothing for ms milliseconds
  mouse:<x>,<y>                move the ABSOLUTE pointer to (x,y), each in [0,`+fmt.Sprint(input.PointerAbsRange)+`]
  click[:<button>[:holdMs]]    press+release a button on the ABSOLUTE pointer (default left, default hold)
  mouserel:<dx>,<dy>           move the RELATIVE mouse by (dx,dy) pixels this frame (either may be negative)
  clickrel[:<button>[:holdMs]] press+release a button on the RELATIVE mouse (default left, default hold)

key names: up down left right enter escape tab space, f1..f12,
  shift_l shift_r ctrl_l ctrl_r alt_l alt_r meta_l meta_r, 0..9, a..z
button names: a b x y start select lb rb lt rt dup ddown dleft dright
axis names: lx ly rx ry
mouse button names: left right

The ABSOLUTE pointer (mouse:/click:) is an INPUT_PROP_DIRECT device - like a
touchscreen - for clicking desktop GUIs under kwin-wayland, where xdotool/
XTEST cannot reach the real Wayland pointer. The RELATIVE mouse (mouserel:/
clickrel:) is an ordinary mouse device instead - use it for a fullscreen
game's own menu cursor, which typically reads RAW/RELATIVE motion and never
reacts to the absolute pointer's events at all (e.g. Hogwarts Legacy).

examples:
  rigbench input send key:enter
  rigbench input send btn:a
  rigbench input send --delay 500 btn:start:150 wait:1000 key:down key:enter
  rigbench input send --backend manual key:enter
  rigbench input send chord:shift_r+f12   # MangoHud frametime-log toggle
  rigbench input send mouserel:100,0 mouserel:0,50 clickrel
`)
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}

	steps, err := input.ParseSteps(fs.Args())
	if err != nil {
		fmt.Fprintln(os.Stderr, "rigbench:", err)
		return 2
	}

	var backend input.Backend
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

	// From here on the backend holds a resource (uinput's virtual device)
	// that must be released before this function returns, on every exit
	// path - see closeBackend, called explicitly at the end (so its result
	// is part of the reported outcome) and deferred as a safety net for
	// every early return above it.
	closed := false
	closeBackend := func() error {
		if closed {
			return nil
		}
		closed = true
		return backend.Close()
	}
	defer closeBackend()

	raw := make([]string, len(steps))
	for i, s := range steps {
		raw[i] = s.Raw()
	}
	// This synthesises input into whatever currently has focus - a
	// keyboard key in particular can act on a focused window (a stray
	// Enter or Escape). Naming exactly what will be sent, before the delay
	// below elapses, is what lets an operator Ctrl-C a mistake instead of
	// finding out after the fact.
	fmt.Printf("WARNING: about to send %d step(s) via %q to whatever currently has focus: %s\n",
		len(steps), backend.Name(), strings.Join(raw, " "))
	fmt.Printf("starting in %dms - Ctrl-C now to abort\n", *delayMs)
	time.Sleep(time.Duration(*delayMs) * time.Millisecond)

	for i, s := range steps {
		fmt.Printf("[%d/%d] %s\n", i+1, len(steps), s.Describe())
		if err := s.Execute(backend); err != nil {
			fmt.Fprintf(os.Stderr, "rigbench: step %d (%s) failed: %v\n", i+1, s.Raw(), err)
			return 1
		}
	}

	if err := closeBackend(); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench: closing backend:", err)
		return 1
	}
	fmt.Println("done")
	return 0
}
