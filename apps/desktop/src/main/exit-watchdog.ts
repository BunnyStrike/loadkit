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

/** Long enough for a healthy quit (a few seconds on the Steam Machine), far short of the
 *  relauncher's own cap so a relaunch always finds us gone. */
export const EXIT_WATCHDOG_MS = 10_000;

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
