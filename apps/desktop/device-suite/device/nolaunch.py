"""The no-launch file: while it and the test-channel flag both exist, Loadkit refuses every launch and reports a
`launchBlocked` event (src/main/test-channel/launch-lock.ts). The runner sets it around the checks that press buttons
on Loadkit's home, where one press mapped wrong can start the last game, and clears it after.

The file holds the current boot id. The ops take no path: they act on the one pinned file (`Pins.no_launch_file`), like the watchdog's restore, which
removes it as well. It is made only where Loadkit's own folder already is; the helper does not create that folder."""
import os

from watchdog import Pins

BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id'


class NoLaunch:
    def __init__(self, pins=None, boot_id_file=BOOT_ID_FILE):
        self._pins = pins or Pins()
        self._boot_id_file = boot_id_file

    @property
    def path(self) -> str:
        return self._pins.no_launch_file

    def set(self) -> None:
        # Loadkit honours the file only while it holds the current boot id (src/main/test-channel/boot-id.ts), so a lock a
        # reboot or a crash leaves behind locks nothing. Read first: no boot id, no lock file.
        with open(self._boot_id_file, encoding='utf-8') as f:
            boot_id = f.read().strip()
        if not boot_id:
            raise OSError(f'{self._boot_id_file} is empty, so there is no boot id to lock with')
        # A symlink at the pinned path is refused (ELOOP), not followed: this runs as the device's user and must only ever
        # create or touch this one file. The descriptor is not handed to children.
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            os.fchmod(fd, 0o600)
            os.write(fd, f'{boot_id}\n'.encode())
        finally:
            os.close(fd)

    def clear(self) -> None:
        try:
            os.remove(self.path)
        except FileNotFoundError:
            pass
