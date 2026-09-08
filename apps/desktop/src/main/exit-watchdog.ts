/**
 * A deadline on quitting.
 *
 * WHY. On the Steam Machine (0.1.29 → 0.1.30, 2026-09-08) "Restart to update" did everything
 * it should — the new AppImage was moved into place, before-quit ran (diagnostics snapshot
 * written, Steam Input released), the window closed and the renderer exited — and then the main
 * process sat in Chromium's shutdown forever: idle in epoll, no windows, SIGTERM ignored for
 * 10 s, only SIGKILL ended it. Steam kept the shortcut "running" (black screen, MENU / ABORT
 * GAME), and the relauncher's request landed on a live process, which Steam treats as "bring to
 * front". Nothing in our own quit handlers blocks (none call preventDefault, none await), so the
 * hang is below us; this is the guard while that is chased.
 *
 * WHAT. Arm it right after asking Electron to quit. If the process is still here when the
 * deadline passes, `app.exit()` ends it directly. Everything that must happen on quit has by
 * then already happened: electron-updater's install is synchronous inside quitAndInstall, and
 * Electron runs `before-quit` synchronously inside `app.quit()`. If the quit completes first,
 * the process is gone and the timer with it. Safe to arm twice.
 */

/** How long to let a quit finish gracefully before ending the process directly.
 *
 *  It nearly always WILL need to: the evdev gamepad reader opens each controller with a blocking
 *  read on the libuv threadpool (src/main/gamepad/index.ts), and that read cannot be interrupted
 *  on quit — closing the fd does not unblock a read already in flight — so an outstanding
 *  threadpool request keeps the process alive after every window has closed. Diagnosed on the
 *  Steam Machine on 2026-09-08 (main thread idle in do_epoll_wait, a libuv-worker stuck in
 *  evdev_read). So this is the normal exit mechanism in Game Mode, not a rare backstop.
 *
 *  Kept short so a couch quit / update relaunch comes back promptly rather than sitting on a
 *  black screen — the only quit work that wants time is the best-effort diagnostics flush, which
 *  will not complete in seconds if it has not already. Still far under the Steam relauncher's cap
 *  so a relaunch always finds us gone. */
export const EXIT_WATCHDOG_MS = 4_000;

export interface ExitWatchdogDeps {
  exit: (code: number) => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  log?: (message: string) => void;
  ms?: number;
}

/** Effect: schedules the forced exit. Returns nothing a caller could misuse — there is no
 *  cancelling a quit once asked for. */
export function armExitWatchdog(reason: string, deps: ExitWatchdogDeps): void {
  const ms = deps.ms ?? EXIT_WATCHDOG_MS;
  deps.setTimeout(() => {
    deps.log?.(`[loadkit] still running ${ms} ms after quit (${reason}); exiting directly`);
    deps.exit(0);
  }, ms);
}
