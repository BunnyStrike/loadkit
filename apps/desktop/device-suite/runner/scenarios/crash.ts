// Spec scenarios 8-10: the pad survives crashes. Loadkit killed with SIGKILL (idle, and with a game
// running), a game killed from under Loadkit, and the pad unplugged during a held direction.
import { LOADKIT_PROCESS, RUNNING_GAME_PROCESS, type RunContext } from '../context';
import { stopAll } from '../cleanup';
import { ChannelNotReachableError, type PadPressResult, type ProcKillResult } from '../helper-client';
import type { CheckResult } from '../results';
import {
  assertIdle, FALLBACK_MODEL, GAMES, handback, launchFromLoadkit, OWN_LAUNCH_URL, recently, RELEASE_LINE, startLoadkit, steamMark, untilLoadkitTakesPresses,
  type Lk,
} from './handoffs';
import type { Scenario } from './index';
import { sleep } from './navigate';
import { check, failed, REAL_TIMING, suitePresses, toLoadkit, toProbeGame, toSteam, type Timing } from './observe';
import { logMark, nodesOf, plug, unplug, waitListed, warmUp } from './pads';

export type CrashConfig = {
  /** How long the held direction is held (the helper lets go by itself; the pad is unplugged long before). */
  holdMs: number;
  /** How long the held direction has been repeating before the pad is unplugged. */
  unplugAfterMs: number;
  /** How long to watch for a repeat that never stops after the unplug. */
  watchMs: number;
};
const DEFAULTS: CrashConfig = { holdMs: 5000, unplugAfterMs: 700, watchMs: 1500 };

/** The Steam Input pin must be released within this long of Loadkit dying. */
const RELEASE_LIMIT_MS = 500;
/** After the unplug, a repeat later than this is a stuck one (the helper stops the key, so nothing should come). */
const UNPLUG_GRACE_MS = 500;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const probe = GAMES.find((g) => g.id === 'probe')!;

export function createCrash(timing: Partial<Timing> = {}, config: Partial<CrashConfig> = {}): Scenario {
  const t: Timing = { ...REAL_TIMING, ...timing };
  const cfg: CrashConfig = { ...DEFAULTS, ...config };
  return { id: 'crash', title: 'Crash recovery (spec 8-10)', timeoutMs: 20 * 60_000, run: (ctx) => runCrash(ctx, t, cfg) };
}
export const crash = createCrash();

/** Whatever is left from the last step is stopped, then Loadkit is started in front (startLoadkit refuses while any of it is still running). */
async function freshLoadkit(ctx: RunContext, t: Timing, lk: Lk): Promise<{ pid: number; startAt: number }> {
  await stopAll(ctx.h, [RUNNING_GAME_PROCESS, LOADKIT_PROCESS]).catch(() => {});
  const started = await startLoadkit(ctx, t);
  lk.pid = started.pid;
  return started;
}

/** A walk right after a fresh start: first until Loadkit takes presses, which it drops (reporting nothing) at first. */
async function launchFromFresh(ctx: RunContext, t: Timing, spec: typeof probe): Promise<{ at: number; pid: number }> {
  await untilLoadkitTakesPresses(ctx, t);
  return launchFromLoadkit(ctx, t, spec);
}

/** Loadkit started again after a kill must work: the pad acts in it within 500 ms. Returns what is wrong, or null, and the handback time. */
async function relaunch(ctx: RunContext, t: Timing, id: string, lk: Lk): Promise<{ problem: string | null; ms?: number }> {
  try {
    const started = await startLoadkit(ctx, t);
    lk.pid = started.pid;
    const mark = await steamMark(ctx);
    const r = await handback(ctx, t, id, { startAt: started.startAt, mark, what: 'Loadkit was started again', obs: toLoadkit(ctx, t, { pid: started.pid, mark, ignoreUrls: OWN_LAUNCH_URL }) });
    return r.status === 'pass' ? { problem: null, ms: r.timings?.handbackMs } : { problem: `after relaunch: ${r.detail}` };
  } catch (e) {
    if (e instanceof ChannelNotReachableError) throw e;
    return { problem: `Loadkit did not start again: ${message(e)}` };
  }
}

/**
 * SIGKILL Loadkit's main process, idle or with the probe game running. Steam's log must show the pin released within 500 ms
 * (the channel dies with Loadkit, so the log is the only witness), the pad must be where it belongs (Steam's home when idle,
 * the game when one runs), and Loadkit must start again and work.
 */
async function killLoadkit(ctx: RunContext, t: Timing, lk: Lk, inGame: boolean): Promise<CheckResult> {
  const id = inGame ? 'crash.killLoadkit.inGame' : 'crash.killLoadkit.idle';
  const model = ctx.steamModel;
  await freshLoadkit(ctx, t, lk);
  if (inGame) await launchFromFresh(ctx, t, probe);
  const steamChecked = !inGame && model !== null;
  const mark = await steamMark(ctx);
  if (steamChecked) await ctx.h.request('capture.start');
  const problems: string[] = [];
  const timings: Record<string, number> = {};
  let exitAt: number;
  let where: string;
  try {
    const kill = await ctx.h.request<ProcKillResult>('proc.kill', { pid: lk.pid, signal: 'SIGKILL' });
    exitAt = (await ctx.h.request<{ at: number }>('proc.exited', { pid: lk.pid, timeoutMs: 15_000 }, 20_000)).at;
    const release = await ctx.h.request<{ at: number | null }>('steamlog.waitFor', { ...mark, pattern: RELEASE_LINE.source, timeoutMs: RELEASE_LIMIT_MS + 1500 }, RELEASE_LIMIT_MS + 6500);
    // From the kill, not the exit. The mark precedes the kill, so a release line older than it is some other release, not this kill's.
    const releaseMs = release.at === null ? null : release.at - kill.at;
    if (releaseMs !== null && releaseMs >= 0) timings.releaseMs = releaseMs;
    if (releaseMs === null || releaseMs < 0 || releaseMs > RELEASE_LIMIT_MS) {
      const why = releaseMs === null ? "Steam's log never showed forceinputappid/0"
        : releaseMs < 0 ? `a release line came ${-releaseMs} ms before the kill, so it is not this kill's` : `released after ${releaseMs} ms`;
      problems.push(`no release within ${RELEASE_LIMIT_MS} ms (${why})`);
    }
    // Where the pad went: the game still in front keeps it; with nothing else running, Steam takes it.
    where = "Steam taking the pad not checked: no fake pad Steam accepts";
    if (inGame || steamChecked) {
      const hb = await handback(ctx, t, id, {
        startAt: exitAt, mark, model, what: 'Loadkit was killed',
        obs: inGame ? toProbeGame(ctx, t, { mark, ignoreUrls: RELEASE_LINE }) : toSteam(ctx, t),
      });
      if (hb.timings?.handbackMs !== undefined) timings.handbackMs = hb.timings.handbackMs;
      if (hb.status !== 'pass') problems.push(hb.detail);
      const ms = hb.timings?.handbackMs;
      where = `${inGame ? 'the game' : 'Steam'} had the pad${ms === undefined ? '' : ` ${ms} ms after`}`;
    }
  } finally {
    if (steamChecked) await ctx.h.request('capture.stop').catch(() => {});
  }

  if (inGame) await stopAll(ctx.h, [RUNNING_GAME_PROCESS]).catch(() => {});
  const again = await relaunch(ctx, t, id, lk);
  if (again.problem) problems.push(again.problem);
  if (again.ms !== undefined) timings.relaunchHandbackMs = again.ms;
  if (problems.length > 0) return failed(ctx, id, problems.join('; '), { since: exitAt, mark, timings, model });
  return check(id, 'pass', `the pin was released ${timings.releaseMs} ms after the kill; ${where}; Loadkit started again and the pad worked`, { timings, model });
}

/** SIGKILL the probe game while it is in front: Loadkit must have the pad within 500 ms. */
async function killGame(ctx: RunContext, t: Timing, lk: Lk): Promise<CheckResult> {
  const id = 'crash.killGame';
  await freshLoadkit(ctx, t, lk);
  const front = await launchFromFresh(ctx, t, probe);
  const mark = await steamMark(ctx);
  await ctx.h.request<ProcKillResult>('proc.kill', { pid: front.pid, signal: 'SIGKILL' });
  const { at } = await ctx.h.request<{ at: number }>('proc.exited', { pid: front.pid, timeoutMs: 15_000 }, 20_000);
  return handback(ctx, t, id, { startAt: at, mark, model: ctx.steamModel, what: 'the game was killed', obs: toLoadkit(ctx, t, { pid: lk.pid, mark }) });
}

/** Unplug the pad during a held direction: no repeat goes on; plug it back: Loadkit lists it and a press acts. */
async function replug(ctx: RunContext, t: Timing, cfg: CrashConfig, lk: Lk, model: string): Promise<CheckResult> {
  const id = 'crash.replug';
  await freshLoadkit(ctx, t, lk);
  // Presses into a Loadkit that has only just started, as a player would make (LOAD-153). Without them the
  // check passed, with them the replugged pad was never listed: Loadkit reported only a changed list, and the
  // pad came back under the same node paths. It now reports a node it reopened.
  await untilLoadkitTakesPresses(ctx, t);
  await warmUp(ctx, t); // a window that has only just taken focus ignores its first presses
  const { at } = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: 'down', holdMs: cfg.holdMs });
  await sleep(cfg.unplugAfterMs);
  const { at: unplugAt } = await unplug(ctx, ctx.tag);
  await sleep(cfg.watchMs);
  const problems: string[] = [];
  const late = suitePresses(ctx, lk.nodes, unplugAt + UNPLUG_GRACE_MS).filter((e) => e.fate === 'acted');
  if (late.length > 0) problems.push(`the held direction kept repeating: ${late.length} acted presses after the pad was unplugged, the last ${late.at(-1)!.at - unplugAt} ms after`);

  const mark = logMark(ctx);
  const pad = await plug(ctx, model, ctx.tag);
  lk.nodes = nodesOf(pad);
  if (!(await waitListed(ctx, lk.nodes, mark, t))) problems.push(`Loadkit's devices event never listed the replugged pad (${lk.nodes.join(', ')})`);
  else {
    await warmUp(ctx, t); // a pad that was only just plugged in may swallow its first presses
    const press = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: 'up' });
    await sleep(t.settleMs);
    if (!suitePresses(ctx, lk.nodes, press.at).some((e) => e.fate === 'acted')) problems.push('a press after the replug acted on nothing');
  }
  if (problems.length > 0) return failed(ctx, id, problems.join('; '), { since: at, model });
  return check(id, 'pass', 'no repeat after the unplug; Loadkit listed the pad again and a press acted', { model });
}

async function runCrash(ctx: RunContext, t: Timing, cfg: CrashConfig): Promise<CheckResult[]> {
  await assertIdle(ctx);
  await ctx.h.request('focus.watch');
  ctx.focusWatching = true;
  const model = ctx.steamModel ?? FALLBACK_MODEL;
  const pad = await plug(ctx, model, ctx.tag);
  const lk: Lk = { pid: 0, nodes: nodesOf(pad) };
  const step = async (id: string, fn: () => Promise<CheckResult>): Promise<CheckResult> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ChannelNotReachableError) throw e;
      return failed(ctx, id, message(e), { since: recently(ctx), model: ctx.steamModel });
    }
  };
  try {
    return [
      await step('crash.killLoadkit.idle', () => killLoadkit(ctx, t, lk, false)),
      await step('crash.killLoadkit.inGame', () => killLoadkit(ctx, t, lk, true)),
      await step('crash.killGame', () => killGame(ctx, t, lk)),
      await step('crash.replug', () => replug(ctx, t, cfg, lk, model)),
    ];
  } finally {
    await stopAll(ctx.h, [RUNNING_GAME_PROCESS, LOADKIT_PROCESS]).catch(() => {});
    await unplug(ctx, ctx.tag).catch(() => {});
    ctx.focusWatching = false;
    await ctx.h.request('focus.unwatch').catch(() => {});
  }
}
