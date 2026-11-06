import { spawn as nodeSpawn } from 'node:child_process';
import { STEAM_FORCE_INPUT_RELEASE_URL, STEAM_KEYBOARD_CLOSE_URL } from './force-input';
import { envSetenvArgs } from './relaunch';

/**
 * Releases Steam Input from OUTSIDE this process, whenever this process ends — however it ends.
 *
 * WHY. Loadkit pins Steam Input to its own app id with `steam://forceinputappid/<AppID>` (see
 * force-input.ts). Steam keeps that pin until someone sends `forceinputappid/0`, and the only
 * sender used to be a `before-quit` handler. Measured on the Steam Machine 2026-09-24 (0.1.49):
 * Loadkit died of SIGBUS at 10:34:07 with NO `before-quit` (update-debug.log has no line for it),
 * and Steam's controller_ui.txt then logged
 *
 *     OnFocusWindowChanged URL Forcing to window type: k_EWindowTypeGame, 3219050300
 *
 * on every focus change for the next five minutes — Steam kept applying the dead app's gamepad
 * template to its own UI, so the pad did nothing there except as a trackpad mouse, until a reboot
 * cleared the pin. On every session that DID reach `before-quit` (all of 2026-09-23) those lines
 * stop at the quit, so the release itself works; it just must not depend on a graceful exit,
 * which this app never reliably gets in Game Mode (see exit-killer.ts, and the SIGBUS note in
 * RUNBOOK.md).
 *
 * WHAT. At startup (only when Steam launched us — the same gate as the force itself) we spawn a
 * detached watcher that polls our pid with `kill -0` and, once it is gone, fires the release.
 * SIGKILL, SIGBUS, a crash or a clean quit all end the same way. The `before-quit` release stays
 * as the fast path; a second `forceinputappid/0` is harmless.
 *
 * Same launch mechanics as steam/relaunch.ts, for the same reasons: `systemd-run --user` keeps the
 * watcher out of the Steam launch tree's teardown, and it needs our environment forwarded via
 * `--setenv` or its `steam -ifrunning` silently reaches nothing (the 0.1.32 relaunch miss).
 *
 * An update relaunch is safe: the relauncher waits for the same pid plus a settle delay before
 * asking Steam to start us, and the new instance forces its own id ~1.5 s after its window shows,
 * so this release always lands before the new pin.
 */

/** The shell program. Pure. No time cap: it lives exactly as long as Loadkit does. */
export function inputReleaseWatcherScript(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return (
    `while kill -0 ${pid} 2>/dev/null; do sleep 1; done; ` +
    `steam -ifrunning "${STEAM_FORCE_INPUT_RELEASE_URL}"; ` +
    // After the release, which is the one that has to be quick. See STEAM_KEYBOARD_CLOSE_URL.
    `exec steam -ifrunning "${STEAM_KEYBOARD_CLOSE_URL}"`
  );
}

export interface WatcherCommand { file: string; args: string[] }

/** The two ways to start it, in preference order. Pure. `setenvArgs` go into the systemd unit
 *  (see envSetenvArgs); the detached-shell fallback inherits our environment as our child. */
export function inputReleaseWatcherCommands(
  pid: number,
  unitSuffix: string,
  setenvArgs: string[] = [],
): { primary: WatcherCommand; fallback: WatcherCommand } | null {
  const script = inputReleaseWatcherScript(pid);
  if (!script) return null;
  const suffix = unitSuffix.replace(/[^A-Za-z0-9._-]/g, '') || 'x';
  return {
    primary: { file: 'systemd-run', args: ['--user', '--collect', '--quiet', `--unit=loadkit-input-release-${suffix}`, ...setenvArgs, '/bin/sh', '-c', script] },
    fallback: { file: 'sh', args: ['-c', script] },
  };
}

export interface WatcherChild {
  unref(): void;
  on(event: 'error' | 'exit', cb: (arg: unknown) => void): unknown;
}

export interface InputReleaseWatcherDeps {
  spawn: (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => WatcherChild;
  pid: number;
  now: () => number;
  env: Record<string, string | undefined>;
  log?: (message: string) => void;
}

const defaultDeps = (): InputReleaseWatcherDeps => ({
  spawn: (f, a, o) => nodeSpawn(f, a, o),
  pid: process.pid,
  now: () => Date.now(),
  env: process.env,
});

/**
 * Effect: start the watcher. Never throws — startup must not fail over this; the worst case is the
 * status quo ante (only `before-quit` releases). Returns true when something was started.
 */
export function armSteamInputReleaseWatcher(override: Partial<InputReleaseWatcherDeps> = {}): boolean {
  const deps: InputReleaseWatcherDeps = { ...defaultDeps(), ...override };
  const cmds = inputReleaseWatcherCommands(deps.pid, String(deps.now()), envSetenvArgs(deps.env));
  if (!cmds) return false;
  const opts = { detached: true as const, stdio: 'ignore' as const };
  const startFallback = (why: string): boolean => {
    deps.log?.(`[loadkit] steam input release watcher: systemd-run ${why}; using a detached shell instead`);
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
    deps.log?.('[loadkit] steam input release watcher armed outside the process');
    return true;
  } catch (err) {
    return startFallback(`threw (${String((err as Error)?.message ?? err)})`);
  }
}
