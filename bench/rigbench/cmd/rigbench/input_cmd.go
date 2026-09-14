// This file backs `rigbench input cmd`, the thin client half of the
// persistent-device runner (see input_serve.go's package doc for why this
// pair exists). It deliberately creates no input.Backend and holds no
// device of its own - the entire point of `serve` is that ONE device
// outlives many separate `cmd` invocations, so a client that opened its
// own device would defeat the design it exists to support. This file is a
// plain unix-domain-socket client and needs no build tag: it cross-
// compiles for every `make build-all` target the same way input_serve.go
// does.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"net"
	"os"
	"strings"
	"time"
)

// dialTimeout bounds how long `input cmd` waits to connect before
// reporting no server is running - long enough to not false-negative on a
// briefly busy socket, short enough that a genuinely absent server fails
// fast rather than hanging.
const dialTimeout = 3 * time.Second

func runInputCmd(args []string) int {
	fs := flag.NewFlagSet("input cmd", flag.ContinueOnError)
	socketPath := fs.String("socket", defaultSocketPath, "unix domain socket of a running 'rigbench input serve'")
	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, `usage: rigbench input cmd [--socket PATH] <step...>

Sends one or more steps (same syntax as 'rigbench input send' - see
'rigbench input send --help') to a running 'rigbench input serve' and
prints its ack. The special step 'quit' tells the server to shut down
instead of being parsed as a step.

examples:
  rigbench input cmd btn:ddown
  rigbench input cmd btn:start:150 wait:1000 key:down key:enter
  rigbench input cmd quit

default socket: %s
`, defaultSocketPath)
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() == 0 {
		fs.Usage()
		return 2
	}

	// The server parses steps itself (executeLine), so this client sends
	// the raw text through unexamined - it never duplicates ParseSteps'
	// vocabulary or validation, only joins the arguments back into the one
	// line the wire protocol expects.
	line := strings.Join(fs.Args(), " ")

	conn, err := net.DialTimeout("unix", *socketPath, dialTimeout)
	if err != nil {
		fmt.Fprintf(os.Stderr, "rigbench: could not connect to %s: %v (is 'rigbench input serve' running?)\n", *socketPath, err)
		return 1
	}
	defer conn.Close()

	if _, err := fmt.Fprintln(conn, line); err != nil {
		fmt.Fprintln(os.Stderr, "rigbench: sending command:", err)
		return 1
	}

	sc := bufio.NewScanner(conn)
	if !sc.Scan() {
		if err := sc.Err(); err != nil {
			fmt.Fprintln(os.Stderr, "rigbench: reading reply:", err)
		} else {
			fmt.Fprintln(os.Stderr, "rigbench: server closed the connection with no reply")
		}
		return 1
	}

	reply := sc.Text()
	fmt.Println(reply)
	if strings.HasPrefix(reply, "error:") {
		return 1
	}
	return 0
}
