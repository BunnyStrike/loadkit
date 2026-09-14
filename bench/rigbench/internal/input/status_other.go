//go:build !linux

package input

import (
	"fmt"
	"runtime"
)

// UinputStatus reports the fixed answer on any non-Linux platform: uinput
// is a Linux kernel facility and simply does not exist elsewhere.
func UinputStatus() Status {
	return Status{Detail: fmt.Sprintf("uinput is Linux-only; unsupported on this platform (GOOS=%s)", runtime.GOOS)}
}
