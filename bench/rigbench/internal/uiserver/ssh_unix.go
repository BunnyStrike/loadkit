//go:build !windows

package uiserver

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"
)

// verifyControlDirOwnerAndMode enforces that dir (whose already-Lstat'd info
// is fi) is owned by this process's uid and has mode exactly 0700. This is
// the check that actually closes the gap os.MkdirAll leaves open - see
// sshControlDir's comment in ssh.go: MkdirAll returns nil for a directory
// that already exists no matter who owns it, so this runs every time
// sshControlDir observes the directory, rejecting one a local attacker
// pre-created (world-writable, or owned by them) instead of silently
// trusting it.
func verifyControlDirOwnerAndMode(dir string, fi fs.FileInfo) error {
	if fi.Mode().Perm() != 0o700 {
		return fmt.Errorf("%s has mode %o, want 0700 - it may be shared with another user", dir, fi.Mode().Perm())
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); ok && int(st.Uid) != os.Getuid() {
		return fmt.Errorf("%s is owned by another user", dir)
	}
	return nil
}
