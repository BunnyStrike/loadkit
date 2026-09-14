//go:build !linux

// This file backs `rigbench input-selftest` on every non-Linux platform. It
// exists so the command still cross-compiles for windows/amd64 (one of the
// two non-Linux targets `make build-all` builds) - see
// internal/input/backend_uinput_other.go for the same pattern one layer
// down, which this simply reports rather than re-explains.
package main

import (
	"fmt"
	"runtime"
)

// runInputSelftest reports clearly that uinput is unsupported here and
// fails, rather than attempting anything (there is nothing to attempt -
// internal/input.NewUinput on this platform always returns an error) or
// letting an unhandled flag panic the process.
func runInputSelftest(args []string) int {
	fmt.Printf("rigbench input-selftest: uinput is Linux-only; unsupported on this platform (GOOS=%s)\n", runtime.GOOS)
	return 1
}
