import { spawn as nodeSpawn } from 'node:child_process';

/**
 * An exit deadline that lives OUTSIDE this process.
 *
 * WHY IT CANNOT BE A TIMER IN HERE. Loadkit does not exit on its own after a quit in SteamOS Game
 * Mode: the evdev gamepad reader held a blocking read on the libuv threadpool that never returned
 * (see exit-watchdog.ts; that read is gone since 2026-10-25, gamepad/device.ts, but this killer stays until the quit is
 * re-measured on hardware without it). Three releases tried to force it with an in-process `setTimeout` →
 * `app.exit(0)` → `SIGKILL`. The instrumented run (0.1.36, Steam Machine, 2026-09-08) proved that
 * can never work: update-debug.log recorded
 *
 *     22:02:53.179Z quit requested from settings
 *     22:02:53.186Z before-quit: arming exit watchdog
 *
 * and then NOTHING, with the process still alive minutes later. The watchdog was armed and its
 * callback never ran — once `app.quit()` starts tearing Electron down, the main process stops
 * pumping JS timers. A deadline scheduled inside the dying event loop is unreachable by
 * construction.
 *
 * WHAT THIS DOES INSTEAD. On quit we spawn a tiny detached shell that watches our pid from
 * outside, and SIGKILLs it if it is still alive after `seconds`. Nothing inside this process can
 * block it. This is the same mechanism that has demonstrably worked all along — the Steam
 * relauncher's own `kill -KILL` at its cap is the only thing that has ever ended this app — just
 * made unconditional and fast instead of a 45 s side effect of the relaunch path.
 *
 * Preference order mirrors steam/relaunch.ts for the same reason: `systemd-run --user` puts the
 * watcher in its own cgroup under the user's systemd, so Steam's launch-wrapper teardown cannot
 * take it with us; a detached `sh` is the fallback where there is no user manager.
 */

/** How long to let a quit finish before the external watcher kills us.
 *
 *  Measured on the Steam Machine (0.1.37, 2026-09-08): the graceful exit NEVER wins in Game Mode —
 *  the in-process watchdog's timer does not run at all after `app.quit()`, and update-debug.log
 *  shows only the arming lines, so every second of this budget is dead time the operator spends
 *  looking at a black screen. Kept above zero so a machine where the loop IS still running (a
 *  normal desktop quit) can exit cleanly first and never be killed mid-flush, but no longer
 *  padded for a graceful path that does not exist here. */
export const EXIT_KILL_AFTER_S = 3;

/** The shell program. Pure. Polls with `kill -0` (signal 0 = existence check, kills nothing) so a
 *  process that exits on its own is simply never signalled. */
export function exitKillerScript(pid: number, seconds: number = EXIT_KILL_AFTER_S): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const wait = Math.max(1, Math.floor(seconds));
  return (
    `i=0; while kill -0 ${pid} 2>/dev/null && [ $i -lt ${wait} ]; do sleep 1; i=$((i+1)); done; ` +
    `if kill -0 ${pid} 2>/dev/null; then kill -KILL ${pid} 2>/dev/null; fi`
  );
}

export interface KillerCommand { file: string; args: string[] }

/** The two ways to start it, in preference order. Pure. */
export function exitKillerCommands(
  pid: number,
  unitSuffix: string,
  seconds?: number,
): { primary: KillerCommand; fallback: KillerCommand } | null {
  const script = exitKillerScript(pid, seconds);
  if (!script) return null;
  const suffix = unitSuffix.replace(/[^A-Za-z0-9._-]/g, '') || 'x';
  return {
    primary: { file: 'systemd-run', args: ['--user', '--collect', '--quiet', `--unit=loadkit-exit-${suffix}`, '/bin/sh', '-c', script] },
    fallback: { file: 'sh', args: ['-c', script] },
  };
}

export interface KillerChild {
  unref(): void;
  on(event: 'error' | 'exit', cb: (arg: unknown) => void): unknown;
}

export interface ExitKillerDeps {
  spawn: (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => KillerChild;
  pid: number;
  now: () => number;
  seconds?: number;
  log?: (message: string) => void;
}

const defaultDeps = (): ExitKillerDeps => ({
  spawn: (f, a, o) => nodeSpawn(f, a, o),
  pid: process.pid,
  now: () => Date.now(),
});

/**
 * Effect: start the external killer. Never throws — a failure here must not turn a quit into a
 * crash; the worst case is the status quo ante (the app hangs and Steam's own teardown deals with
 * it). Returns true when something was started.
 */
export function spawnExitKiller(override: Partial<ExitKillerDeps> = {}): boolean {
  const deps: ExitKillerDeps = { ...defaultDeps(), ...override };
  const cmds = exitKillerCommands(deps.pid, String(deps.now()), deps.seconds);
  if (!cmds) return false;
  const opts = { detached: true as const, stdio: 'ignore' as const };
  const startFallback = (why: string): boolean => {
    deps.log?.(`[loadkit] exit killer: systemd-run ${why}; using a detached shell instead`);
    try {
      deps.spawn(cmds.fallback.file, cmds.fallback.args, opts).unref();
      return true;
    } catch {
      return false;
    }
  };
  try {
    const child = deps.spawn(cmds.primary.file, cmds.primary.args, opts);
    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      startFallback(`failed to start (${String((err as Error)?.message ?? err)})`);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      if (code !== 0 && code !== null) startFallback(`exited ${String(code)}`);
    });
    child.unref();
    deps.log?.(`[loadkit] exit killer armed outside the process (SIGKILL in ${deps.seconds ?? EXIT_KILL_AFTER_S}s if still alive)`);
    return true;
  } catch (err) {
    return startFallback(`threw (${String((err as Error)?.message ?? err)})`);
  }
}
