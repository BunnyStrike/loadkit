import { spawn as nodeSpawn } from 'node:child_process';

/**
 * Relaunching Loadkit THROUGH Steam after an update, instead of relaunching ourselves.
 *
 * WHY. In SteamOS Game Mode Loadkit is a Steam shortcut, and everything that makes it work
 * there comes from Steam having launched it: `SteamAppId` in the environment drives the
 * `steam://forceinputappid` call that gives the app a controller (src/main/steam/force-input.ts),
 * and gamescope presents only what Steam launched. electron-updater's own relaunch
 * (`quitAndInstall(_, isForceRunAfter = true)`, or the default non-silent path) starts the new
 * AppImage as a plain child process — outside Steam. Measured behaviour of that on the Steam
 * Machine: the window is never shown in Game Mode and the pad is dead. So when Steam launched
 * us, "Restart to update" must quit WITHOUT self-relaunch and ask Steam to start us again.
 *
 * HOW. `steam -ifrunning steam://rungameid/<AppId>` — the same command family as the
 * force-input fix, proven on hardware (2026-09-04). It must arrive AFTER we have exited: while
 * the app is still running, Steam treats the URL as "bring it to the front" and starts nothing.
 * So it is sent by a detached shell that sleeps first and outlives our process.
 */

/** Long enough for electron-updater to move the new AppImage into place and for our process to
 *  be gone by the time Steam looks; short enough to feel like a restart, not a crash. */
export const STEAM_RELAUNCH_DELAY_S = 5;

/** Steam app ids are decimal integers (a non-Steam shortcut's is the low 32 bits of its
 *  64-bit id, e.g. 3219050300). Anything else is refused rather than interpolated into a shell. */
export function steamRunGameUrl(appId: string): string | null {
  return /^\d{1,20}$/.test(appId) ? `steam://rungameid/${appId}` : null;
}

/** Pure: the argv of the detached relauncher, or null for an id that must not be used. */
export function steamRelaunchCommand(
  appId: string,
  delaySeconds: number = STEAM_RELAUNCH_DELAY_S,
): { file: string; args: string[] } | null {
  const url = steamRunGameUrl(appId);
  if (!url) return null;
  const delay = Math.max(0, Math.floor(delaySeconds));
  // `exec` so the shell is replaced by steam and nothing lingers; the URL contains only the
  // digits validated above, so quoting is belt-and-braces, not a security boundary.
  return { file: 'sh', args: ['-c', `sleep ${delay}; exec steam -ifrunning "${url}"`] };
}

export interface SteamRelaunchDeps {
  spawn: (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => { unref(): void };
}

/** Effect: spawn the detached relauncher. Never throws — a failure here must not turn an
 *  update-in-progress into a stuck app, so the caller gets `false` and the update still applies
 *  on quit exactly as it would have without this feature. */
export function scheduleSteamRelaunch(
  appId: string,
  deps: SteamRelaunchDeps = { spawn: (f, a, o) => nodeSpawn(f, a, o) },
): boolean {
  const cmd = steamRelaunchCommand(appId);
  if (!cmd) return false;
  try {
    deps.spawn(cmd.file, cmd.args, { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}
