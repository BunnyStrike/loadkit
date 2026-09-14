//go:build windows

package uiserver

import "io/fs"

// verifyControlDirOwnerAndMode is a no-op on Windows: unix permission bits
// and uid ownership (see the !windows build of this function in
// ssh_unix.go) don't map onto Windows' ACL model the same way, and Go's
// os.Mkdir mode argument is largely ignored there. The directory this driver
// falls back to still lives under the current user's own home directory,
// ~/.rigbench/ssh (only reached when XDG_RUNTIME_DIR is unset, which is the
// common case on Windows), which the OS already scopes to that user by
// default - this platform just cannot make the SAME check the unix build
// does, not that the check is skipped for lack of caring.
func verifyControlDirOwnerAndMode(dir string, fi fs.FileInfo) error {
	return nil
}
