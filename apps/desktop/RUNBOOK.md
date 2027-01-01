# Running LoadKit on a device

For releasing, see [RELEASE.md](RELEASE.md). This page covers what happens to a release once it is on a device.

## Install a test build

Copy the AppImage to the device as `~/Applications/Loadkit-x86_64.AppImage`, make it executable, and add it to Steam as
a non-Steam game.

Don't keep the version number in the name. The updater replaces the installed file only if its name has no version in
it. Otherwise the new version gets a new name, the old file is deleted, and the Steam shortcut stops working.

## Updates

LoadKit checks `https://dl.getloadkit.com/releases` at startup, downloads in the background and installs when it quits.
"Restart to update" does the same at once.

It reads `latest-linux.yml` or `latest-mac.yml` there, or the `beta-` file when **Settings > Beta features** is on. The switch
takes effect at the next start. Turning it off doesn't go back a version: the install waits until stable is newer. An install
goes back only when its own version was [rolled back](RELEASE.md#roll-back).
A new stable version can be out for only a share of installs, so "Up to date" on one device and an update on another is
normal. `Staging percentage` in the app's own log shows where a device falls.

- Started from Steam, LoadKit asks Steam to start it again. If that doesn't happen, open it from the library.
- An update is installed and restarted by the version you quit **from**. To test a change to quitting or updating that
  ships in version N, the device must already run N and update to N+1.
- The installer removes the old AppImage before it moves the new one into place. After a failed update, check that the
  file is still there.
- Updates are off in a development build. `APPIMAGE env is not defined` in the log means the app wasn't started from an
  AppImage.

Quitting, "Restart to update" and the restart through Steam are written to
`~/.config/@novalite/loadkit-desktop/update-debug.log`. Errors from checking or downloading are not: they go to the app's
own log.

## Quitting in Game Mode

A process outside the app ends LoadKit if it is still running a few seconds after you quit, because older
versions could hang there. It stays as a safeguard. If the screen stays black, connect over SSH, find the main process with
`pgrep -fa mount_Loadki` (the one without `--type=`) and end it with `kill -KILL <pid>`. Steam then returns to the library.

## Controller suite

Real controller checks on a Steam Machine. Every release needs a full pass on the exact AppImage.

```sh
pnpm --filter @novalite/loadkit-desktop run device-suite --device <ssh alias> --appimage <path>
```

The device needs this once, before its first run. The exact paths and ids are in `device-suite/runner/context.ts`:

- `/home/deck/Loadkit-0.1.0.AppImage` is a **symlink** to `/home/deck/Applications/Loadkit-x86_64.AppImage`. The suite points
  it at the build under test and puts it back. It refuses a regular file there.
- LoadKit's Steam shortcut starts that symlink, and its Steam app id is `LOADKIT_STEAM_APP_ID`.
- Half-Life and the They Hunger mod are installed.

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
