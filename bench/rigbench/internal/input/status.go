package input

// Status is the result of probing whether a uinput virtual device can be
// created on this machine right now.
type Status struct {
	// Present is true when /dev/uinput exists.
	Present bool
	// Writable is true when the current process can open /dev/uinput for
	// writing. This is a real permission check (access(2) on Linux), not a
	// guess from file mode bits - a POSIX ACL grant (verified on Device A,
	// the findings log: /dev/uinput writable by the unprivileged `deck` user via
	// an ACL, no udev rule or group membership involved) does not show up
	// in a plain rwx mode at all, so a mode-bit check would report "not
	// writable" and be wrong.
	Writable bool
	// Detail is a human-readable explanation of the result above, always
	// non-empty.
	Detail string
}
