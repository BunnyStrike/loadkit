package platform

// SessionVerdict is the result of matching a live session against a recipe's
// requires_session. See SessionSatisfies.
type SessionVerdict int

const (
	// SessionOK: the live session satisfies the requirement.
	SessionOK SessionVerdict = iota
	// SessionMismatch: the live session is confirmed to be the wrong mode (e.g.
	// gamescope when the recipe needs a desktop). The caller should refuse.
	SessionMismatch
	// SessionUnverifiable: the live session is "unknown" so the requirement can
	// neither be confirmed nor denied. The caller should warn and proceed rather
	// than block a legitimate run on inconclusive detection.
	SessionUnverifiable
)

// isDesktopSession reports whether a live Session value counts as a real
// windowing desktop (as opposed to gamescope game mode or unknown).
func isDesktopSession(live string) bool {
	switch live {
	case "desktop", "wayland", "x11":
		return true
	}
	return false
}

// SessionSatisfies reports whether a live session (Info.Session) satisfies a
// recipe's requires_session ("" / "any" / "game" / "desktop"). The returned
// string is a human clause describing the live session, for the caller's
// message; it is empty when the verdict is SessionOK.
func SessionSatisfies(live, required string) (SessionVerdict, string) {
	switch required {
	case "", "any":
		return SessionOK, ""
	case "game":
		switch {
		case live == "gamescope":
			return SessionOK, ""
		case live == "unknown":
			return SessionUnverifiable, "the session mode could not be detected"
		default:
			return SessionMismatch, "this is a desktop session (" + live + "), not gamescope game mode"
		}
	case "desktop":
		switch {
		case isDesktopSession(live):
			return SessionOK, ""
		case live == "unknown":
			return SessionUnverifiable, "the session mode could not be detected"
		default:
			// Today the only value reaching here is "gamescope" (desktop/wayland/
			// x11 are caught above, unknown just before); name it accurately and
			// stay correct if detectSession ever returns another game-mode value.
			desc := live
			if live == "gamescope" {
				desc = "gamescope (game mode)"
			}
			return SessionMismatch, "this is " + desc + ", not a desktop session"
		}
	default:
		// Unreachable in practice: gamerecipe.Load validates requires_session.
		// Treat an unexpected requirement as unverifiable rather than crashing.
		return SessionUnverifiable, "unrecognized requires_session " + required
	}
}
