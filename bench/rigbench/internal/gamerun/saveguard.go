package gamerun

import (
	"fmt"
	"os"
)

// WithSaveGuard runs body inside the save-swap-to-scratch protocol, the exact
// ordering ExecuteFixedRoute uses: recover any crashed swap, DISABLE Steam
// Cloud (refuse to proceed if that fails — installing a save with cloud on
// could overwrite the user's real saves on every device), back up the user's
// saves and install the scratch save, run body, then (deferred, LIFO so
// Restore runs before cloud Enable) restore the user's saves and re-enable
// cloud. Restore/Enable run on success, body error, AND panic. A cleanup
// failure is reported but never overwrites body's error nor is claimed as
// success. Used by the nav loop (slice 2) to guard the game launch; the
// scratch dir is typically an EMPTY directory so the game is forced into New
// Game and any autosaves land in the throwaway save dir.
func WithSaveGuard(saves SaveGuard, cloud CloudGuard, scratchDir string, body func() error) (err error) {
	if rerr := saves.Recover(); rerr != nil {
		return fmt.Errorf("save guard: recovering prior swap: %w", rerr)
	}
	if derr := cloud.Disable(); derr != nil {
		_ = cloud.Enable()
		return fmt.Errorf("save guard: cannot disable Steam Cloud (%w); refusing to run — "+
			"launching with cloud on could overwrite your real saves on every device", derr)
	}
	defer func() {
		if cerr := cloud.Enable(); cerr != nil {
			fmt.Fprintf(os.Stderr, "save guard: WARNING - re-enabling Steam Cloud FAILED (%v); check it before playing\n", cerr)
		}
	}()
	defer func() {
		if rerr := saves.Restore(); rerr != nil {
			fmt.Fprintf(os.Stderr, "save guard: WARNING - restoring your saves FAILED (%v); "+
				"the scratch save may still be installed - restore your backup before playing\n", rerr)
		}
	}()
	if ierr := saves.Install(scratchDir); ierr != nil {
		return fmt.Errorf("save guard: installing scratch save: %w", ierr)
	}
	return body()
}
