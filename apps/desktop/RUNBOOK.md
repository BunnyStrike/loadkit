# Running LoadKit on a device

For releasing, see [RELEASE.md](RELEASE.md). This page covers what happens to a release once it is on a device.

## Install a test build

Copy the AppImage to the device as `~/Applications/Loadkit-x86_64.AppImage`, make it executable, and add it to Steam as
a non-Steam game.

Don't keep the version number in the name. The updater replaces the installed file only if its name has no version in
it. Otherwise it puts each new version beside the old one, and the Steam shortcut keeps starting the old one.

## Updates

LoadKit checks `https://dl.getloadkit.com/releases` at startup, downloads in the background and installs when it quits.
"Restart to update" does the same at once.

- Started from Steam, LoadKit asks Steam to start it again. If that doesn't happen, open it from the library.
- An update is installed and restarted by the version you quit **from**. To test a change to quitting or updating that
  ships in version N, the device must already run N and update to N+1.
- The installer removes the old AppImage before it moves the new one into place. After a failed update, check that the
  file is still there.
- Updates are off in a development build. `APPIMAGE env is not defined` in the log means the app wasn't started from an
  AppImage.

What happened during an update or a quit is written to `~/.config/@novalite/loadkit-desktop/update-debug.log`.

## Quitting in Game Mode

A process outside the app ends LoadKit if it is still running a few seconds after you quit, because a blocked read from
a controller can keep it alive. If the screen stays black, connect over SSH, find the main process with
`pgrep -fa mount_Loadki` (the one without `--type=`) and end it with `kill -KILL <pid>`. Steam then returns to the library.

## Controller suite

Real controller checks on a Steam Machine. Every release needs a full pass on the exact AppImage.

```sh
pnpm --filter @novalite/loadkit-desktop run device-suite --device <ssh alias> --appimage <path>
```

Before you start, make sure nobody is playing and wake the screen: LoadKit can't come to the front over Steam's
screensaver. The suite refuses to start if someone presses a real controller while it is getting ready. **When it
cleans up, it stops every Steam game running on the device.** It then puts the device back as it was, also if the run
is killed.

| Option | Use |
| --- | --- |
| `--only <ids>` | Run some checks while working on them. Never uploaded, never counts for a release |
| `--no-upload` | Keep a full run on your computer |
| `--override "<reason>"` | Accept a failure for this one release, with the reason on record |
| `--force` | Skip only the wait for someone pressing a real controller |

Uploading needs `LOADKIT_DEVICE_SUITE_TOKEN`. Reports go to `~/loadkit-device-suite`, or to `DEVICE_SUITE_OUTPUT_ROOT`.
Open `report.html` in a browser.

| Result | Meaning |
| --- | --- |
| `pass`, `fail` | A `fail` blocks the release |
| `flaky` | Failed, then passed when it ran again. The same check flaky in two runs in a row blocks |
| `known-fail` | Listed in `device-suite/known-failures.json` and still failing. Doesn't block |
| `fixed` | Listed there but passed. Remove its entry |
| `skipped` | Not checked, with the reason. It is not a pass |

`known-failures.json` changes only in a reviewed pull request that names the ticket.
