/**
 * A deadline on quitting — and a guarantee that it actually ends the process.
 *
 * WHY. In SteamOS Game Mode the evdev gamepad reader opened each controller with a blocking read
 * on the libuv threadpool that never returned, so the process did not exit on its own after a quit
 * (diagnosed on the Steam Machine, 2026-09-08). Since 2026-10-25 the reader never blocks
 * (src/main/gamepad/device.ts); this deadline stays until a quit is re-measured on hardware without it. The first watchdog
 * called Electron's `app.exit(0)` at the deadline — but on hardware the app still took the full
 * 45 s until the relauncher's SIGKILL ended it (0.1.31/0.1.32, 2026-09-08), which means
 * `app.exit()` ITSELF blocks on the same stuck threadpool: it tears V8/Node down, and that waits
 * for outstanding libuv requests. So the deadline cannot rely on a graceful exit.
 *
 * WHAT. Arm it right after asking Electron to quit. At the deadline it tries `app.exit(0)` once
 * (clean when it works), then a short grace later, if the process is still alive, sends itself
 * SIGKILL — which nothing in the process can block. Everything that must happen on quit has by
 * then already happened synchronously (electron-updater's install is synchronous inside
 * quitAndInstall; Electron runs `before-quit` synchronously inside `app.quit()`), so a hard kill
 * loses nothing. If the graceful exit does work, the process is already gone and neither timer
 * has anything left to act on.
 */

/** How long to let a quit finish before forcing it. Short so a couch quit / update relaunch comes
 *  back promptly; the only quit work that wants time is the best-effort diagnostics flush, which
 *  will not complete in seconds if it has not already. Well under the Steam relauncher's cap. */
export const EXIT_WATCHDOG_MS = 4_000;

/** Grace between the polite `app.exit(0)` and the un-blockable SIGKILL, so a working graceful exit
 *  is given a moment to land before we escalate. */
export const EXIT_KILL_GRACE_MS = 1_500;

export interface ExitWatchdogDeps {
  /** Electron's `app.exit` — the polite attempt. May itself hang on the stuck threadpool. */
  appExit: (code: number) => void;
  /** Un-blockable last resort: `process.kill(process.pid, 'SIGKILL')`. */
  hardKill: () => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  log?: (message: string) => void;
  ms?: number;
  killGraceMs?: number;
}

/** Effect: schedules the forced exit. There is no cancelling a quit once asked for. */
export function armExitWatchdog(reason: string, deps: ExitWatchdogDeps): void {
  const ms = deps.ms ?? EXIT_WATCHDOG_MS;
  const grace = deps.killGraceMs ?? EXIT_KILL_GRACE_MS;
  deps.setTimeout(() => {
    deps.log?.(`[loadkit] still running ${ms} ms after quit (${reason}); calling app.exit`);
    deps.appExit(0);
    // app.exit may block on the same stuck threadpool it is trying to tear down (measured on
    // hardware), so escalate to a signal the process cannot ignore. If app.exit worked, the
    // process is already gone and this never runs.
    deps.setTimeout(() => {
      deps.log?.(`[loadkit] app.exit did not end the process (${reason}); sending SIGKILL`);
      deps.hardKill();
    }, grace);
  }, ms);
}
