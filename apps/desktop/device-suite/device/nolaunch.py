"""The no-launch file: while it and the test-channel flag both exist, Loadkit refuses every launch and reports a
`launchBlocked` event (src/main/test-channel/launch-lock.ts). The runner sets it around the checks that press buttons
on Loadkit's home, where one press mapped wrong can start the last game, and clears it after.

The ops take no path: they act on the one pinned file (`Pins.no_launch_file`), like the watchdog's restore, which
removes it as well. It is made only where Loadkit's own folder already is; the helper does not create that folder."""
import os

from watchdog import Pins


class NoLaunch:
    def __init__(self, pins=None):
        self._pins = pins or Pins()

    @property
    def path(self) -> str:
        return self._pins.no_launch_file

    def set(self) -> None:
        # A symlink at the pinned path is refused (ELOOP), not followed: this runs as the device's user and must only ever
        # create or touch this one file. The descriptor is not handed to children.
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)

    def clear(self) -> None:
        try:
            os.remove(self.path)
        except FileNotFoundError:
            pass
