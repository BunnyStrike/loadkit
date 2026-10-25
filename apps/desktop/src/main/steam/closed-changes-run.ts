import { spawn as nodeSpawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { steamClientRunning } from '../mods/steam-setup';
import { isGameModeSession } from '../platform';
import {
  applyAll, fsOf, loadPlan, Refusal, problemWith, restoreAll, writeOutcome, type ClosedChangeContext, type Outcome, type SteamChangesInvocation,
} from './closed-changes';
import { RELAUNCH_MAX_WAIT_S, RELAUNCH_SETTLE_S, envSetenvArgs, steamRunGameUrl, type RelaunchChild } from './relaunch';

/**
 * The resident process that restarts Steam to change its files (`<AppImage> --steam-changes=run <change-file> <pid>`).
 *
 * Started by queueSteamChanges as a transient user unit (so it outlives Loadkit and Steam's process group), it does the whole
 * sequence in TypeScript so every result is known and honoured: wait for the old Loadkit to exit, close Steam, apply AT ONCE
 * (backup first), make sure Steam is back, verify, and on a failed verify close Steam again, restore both files and start Steam
 * again; then leave the result for the next Loadkit and relaunch it. The only thing around it is a few lines of shell that
 * write a failure result if this process dies without leaving one (see steamChangesWrapper).
 */

export interface RunTiming {
  /** How long to wait for the old Loadkit before ending it (relaunch.ts's cap). */
  maxWaitS: number;
  settleS: number;
  /** How long Steam gets to close. */
  shutdownS: number;
  /** How long to wait for Game Mode to start Steam again before starting it ourselves (Game Mode only: nothing else restarts it). */
  startS: number;
  /** After Steam is back: time for it to write its own files before we check ours. */
  verifySettleS: number;
  /** How long to wait for Steam before asking it to start Loadkit. */
  relaunchWaitS: number;
}
export const RUN_TIMING: RunTiming = { maxWaitS: RELAUNCH_MAX_WAIT_S, settleS: RELAUNCH_SETTLE_S, shutdownS: 45, startS: 60, verifySettleS: 15, relaunchWaitS: 30 };

export interface RunDeps {
  /** The old Loadkit's pid. */
  pid: number;
  /** The old Loadkit (or any of its processes) is still there. Never counts this process or its children. */
  loadkitAlive(): Promise<boolean>;
  killLoadkit(): Promise<void>;
  steamUp(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** Run to completion; resolves to the exit code (-1: could not start). Never rejects. */
  exec(file: string, args: string[]): Promise<number>;
  /** Start something that must outlive this process (a transient user unit, else a detached process). */
  detach(unit: string, file: string, args: string[]): Promise<boolean>;
  steamBin: string;
  appImage: string;
  /** steam://rungameid/… for the app id the helper pinned (steam/relaunch-target.ts: never a mod's tile); null to start the
   *  AppImage directly. */
  relaunchUrl: string | null;
  unitSuffix: string;
  /** A Game Mode (gamescope) session, which starts Steam again by itself once it exits. In Desktop Mode nothing does, so Steam is
   *  started right after the change instead of after `timing.startS`. */
  gameMode: boolean;
  timing: RunTiming;
  log(message: string): void;
}

/** Polls once a second while `cond` holds; true when it stopped holding within `seconds`. */
async function waitWhile(cond: () => Promise<boolean>, seconds: number, sleep: RunDeps['sleep']): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    if (!(await cond())) return true;
    await sleep(1000);
  }
  return !(await cond());
}

/** The whole restart-and-change sequence. Resolves to the outcome it left; throws only for a change file it must not trust
 *  (nothing has been touched then). Every outcome ends with Loadkit being started again. */
export async function runSteamChange(file: string, ctx: ClosedChangeContext, d: RunDeps): Promise<Outcome> {
  const plan = await loadPlan(file, ctx);
  const t = d.timing;

  const stopSteam = async (): Promise<boolean> => {
    if (await d.steamUp()) await d.exec(d.steamBin, ['-shutdown']);
    return (await waitWhile(d.steamUp, t.shutdownS, d.sleep)) && !(await d.steamUp());
  };
  const startSteam = async () => {
    if (d.gameMode) {
      if (await waitWhile(async () => !(await d.steamUp()), t.startS, d.sleep)) return;
      d.log('[loadkit] steam did not come back by itself; starting it');
    } else if (await d.steamUp()) return;
    await d.detach(`loadkit-steam-start-${d.unitSuffix}`, d.steamBin, ['-silent']);
    await waitWhile(async () => !(await d.steamUp()), 30, d.sleep);
  };
  /** True only when the files really were put back: Steam must be closed, and the restore itself must have worked. */
  const restore = async (): Promise<boolean> => {
    try {
      if (await d.steamUp()) return false;
      await restoreAll(plan, ctx);
      return true;
    } catch (e) {
      d.log(`[loadkit] steam-changes restore failed: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  };
  // If the result cannot be written this throws and does NOT relaunch: the wrapper that started us leaves a result and relaunches
  // (once) whenever we end without one.
  const finish = async (outcome: Outcome, reason?: string): Promise<Outcome> => {
    await writeOutcome(ctx, plan, outcome, reason);
    await fsOf(ctx).remove(file).catch(() => undefined);
    if (d.relaunchUrl) {
      await waitWhile(async () => !(await d.steamUp()), t.relaunchWaitS, d.sleep);
      await d.exec(d.steamBin, ['-ifrunning', d.relaunchUrl]);
    } else await d.detach(`loadkit-relaunch-${d.unitSuffix}`, d.appImage, []);
    return outcome;
  };

  if (!(await waitWhile(d.loadkitAlive, t.maxWaitS, d.sleep))) {
    d.log('[loadkit] the old Loadkit did not exit; ending it');
    await d.killLoadkit();
    await d.sleep(2000);
  }
  await d.sleep(t.settleS * 1000);

  if (!(await stopSteam())) return finish('steam-wont-close');
  try {
    await applyAll(plan, ctx);
  } catch (e) {
    d.log(`[loadkit] steam-changes apply failed: ${e instanceof Error ? e.message : String(e)}`);
    if (e instanceof Refusal) {
      // Turned down before anything was written: say why, in its own words, and put Steam back as it was.
      await startSteam();
      return finish('refused', e.message);
    }
    const restored = await restore();
    await startSteam();
    return finish(restored ? 'failed' : 'unrestored');
  }
  // Steam coming back while the files were being written may have read the old ones: treat it like a failed verify.
  let problem: string | null = null;
  if (await d.steamUp()) problem = 'Steam came back while the change was being made';
  else {
    await startSteam();
    await d.sleep(t.verifySettleS * 1000);
    problem = await problemWith(plan, ctx);
  }
  if (!problem) return finish('ok');
  d.log(`[loadkit] steam did not keep the change: ${problem}`);
  const restored = (await stopSteam()) && (await restore());
  await startSteam();
  return finish(restored ? 'failed' : 'unrestored');
}

/** Exit code for the process: 0 when the sequence ran (its outcome is in the result file), 1 for an untrusted change file or
 *  anything unexpected, 2 for an unknown command. */
export async function runSteamChangesCli(inv: SteamChangesInvocation, ctx: ClosedChangeContext, deps: RunDeps): Promise<number> {
  if (inv.mode !== 'run') return deps.log('[loadkit] steam-changes: unknown command'), 2;
  try {
    deps.log(`[loadkit] steam-changes: ${await runSteamChange(inv.file, ctx, deps)}`);
    return 0;
  } catch (e) {
    deps.log(`[loadkit] steam-changes: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---- Starting processes ----

/** Starts `child` and says whether it came up: it errored or exited non-zero (no), or ran on / exited 0 (yes). */
function came(child: RelaunchChild, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  return new Promise((done) => {
    child.on('error', () => done(false));
    child.on('exit', (code) => done(code === 0 || code === null));
    void sleep(4000).then(() => done(true));
  });
}
export interface SpawnDeps {
  spawn?: (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => RelaunchChild;
  sleep: (ms: number) => Promise<void>;
}
/** Tries each way of starting something in turn (a transient unit first, a plain detached process after). */
export async function startDetached(attempts: readonly (readonly [string, string[]])[], deps: SpawnDeps): Promise<boolean> {
  const spawn = deps.spawn ?? ((f, a, o) => nodeSpawn(f, a, o));
  for (const [file, args] of attempts) {
    try {
      const child = spawn(file, args, { detached: true, stdio: 'ignore' });
      const up = await came(child, deps.sleep);
      child.unref();
      if (up) return true;
    } catch { /* try the next way */ }
  }
  return false;
}

export function findSteamOnPath(env: Record<string, string | undefined>): string | null {
  for (const dir of [...(env.PATH ?? '').split(delimiter), '/usr/bin']) {
    if (!dir) continue;
    try {
      accessSync(join(dir, 'steam'), constants.X_OK);
      return join(dir, 'steam');
    } catch { /* not here */ }
  }
  return null;
}

/** pids named `Loadkit` that are not `self` or anything below it: the process that is exiting, and its helpers. */
export async function loadkitProcesses(proc: string, self: number): Promise<number[]> {
  const parent = new Map<number, number>();
  const named: number[] = [];
  for (const entry of await readdir(proc)) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const comm = (await readFile(join(proc, entry, 'comm'), 'utf8')).trim();
      const stat = await readFile(join(proc, entry, 'stat'), 'utf8');
      parent.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
      if (comm === 'Loadkit') named.push(Number(entry));
    } catch { /* processes exit while being scanned */ }
  }
  const mine = (pid: number): boolean => {
    for (let at: number | undefined = pid, hops = 0; at && hops < 64; at = parent.get(at), hops++) if (at === self) return true;
    return false;
  };
  return named.filter((pid) => !mine(pid)).sort((a, b) => a - b);
}

export interface ProcessRunContext {
  pid: number;
  appImage: string;
  steamBin: string;
  steamAppId: string | undefined;
  env: Record<string, string | undefined>;
  selfPid?: number;
  proc?: string;
  now?: () => number;
}
/** The real thing: /proc for who is alive, `steam` and `systemd-run` for the rest. */
export function processRunDeps(c: ProcessRunContext, log: (m: string) => void): RunDeps {
  const proc = c.proc ?? '/proc', self = c.selfPid ?? process.pid;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const alive = (pid: number) => { try { return process.kill(pid, 0); } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
  const setenv = envSetenvArgs(c.env);
  return {
    pid: c.pid,
    loadkitAlive: async () => alive(c.pid) || (await loadkitProcesses(proc, self).catch(() => [])).length > 0,
    killLoadkit: async () => {
      for (const pid of [c.pid, ...(await loadkitProcesses(proc, self).catch(() => []))]) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
    },
    steamUp: () => steamClientRunning(proc),
    sleep,
    exec: (file, args) => new Promise<number>((done) => {
      try {
        const child = nodeSpawn(file, args, { stdio: 'ignore', env: c.env as NodeJS.ProcessEnv });
        const timer = setTimeout(() => { child.kill('SIGKILL'); done(-1); }, 30000);
        child.on('error', () => { clearTimeout(timer); done(-1); });
        child.on('exit', (code) => { clearTimeout(timer); done(code ?? -1); });
      } catch { done(-1); }
    }),
    detach: (unit, file, args) => startDetached([
      ['systemd-run', ['--user', '--collect', '--quiet', `--unit=${unit}`, ...setenv, file, ...args]],
      [file, args],
    ], { sleep }),
    steamBin: c.steamBin, appImage: c.appImage, relaunchUrl: c.steamAppId ? steamRunGameUrl(c.steamAppId) : null,
    unitSuffix: String((c.now ?? Date.now)()), gameMode: isGameModeSession(c.env), timing: RUN_TIMING, log,
  };
}
