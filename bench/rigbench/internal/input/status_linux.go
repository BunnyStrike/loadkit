//go:build linux

package input

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

// UinputStatus probes /dev/uinput for real: does it exist, and can this
// process write to it right now. See Status for why writability is checked
// with access(2) (unix.Access) rather than by reading os.FileInfo.Mode().
func UinputStatus() Status {
	if _, err := os.Stat(uinputPath); err != nil {
		if os.IsNotExist(err) {
			return Status{Detail: fmt.Sprintf("%s does not exist", uinputPath)}
		}
		return Status{Detail: fmt.Sprintf("%s: stat failed: %v", uinputPath, err)}
	}

	if err := unix.Access(uinputPath, unix.W_OK); err != nil {
		return Status{Present: true, Detail: fmt.Sprintf(
			"%s exists but is not writable by the current user (access: %v)", uinputPath, err)}
	}
	return Status{Present: true, Writable: true, Detail: fmt.Sprintf(
		"%s exists and is writable by the current user", uinputPath)}
}
