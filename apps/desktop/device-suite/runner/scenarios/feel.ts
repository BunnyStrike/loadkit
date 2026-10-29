// Spec scenarios 14-17: how the pad feels. Press-to-screen time on Loadkit's home against Steam's home,
// a held direction's repeat, and 200 rapid presses that must each act exactly once.
import { LOADKIT_PROCESS, type RunContext } from '../context';
import { stopAll } from '../cleanup';
import { ChannelNotReachableError, type CaptureChange, type PadPressResult } from '../helper-client';
import { compareLatency, latencyStats, type Stats } from '../measure';
import type { CheckResult } from '../results';
import { assertIdle, FALLBACK_MODEL, NO_STEAM_PAD, recently, startLoadkit } from './handoffs';
import type { Scenario } from './index';
import { sleep } from './navigate';
import { armSafety, guardPresses, LaunchTripped, notRun, requireLaunchLock, stopLaunched, tripResult, withLaunchLock } from './launch-safety';
import { check, failed, REAL_TIMING, suitePresses, whose, type Press, type Timing } from './observe';
import { nodesOf, plug, unplug, waitForSteam, warmUp } from './pads';

export type FeelConfig = {
  /** Presses per side (spec: 30). */
  samples: number;
  /** Presses are spaced `minGapMs` plus a random 0..`spanMs` apart, so each lands at a random sub-frame offset. */
  minGapMs: number;
  spanMs: number;
  rapidPresses: number;
  rapidGapMs: number;
  holdMs: number;
  random: () => number;
  sleep: (ms: number) => Promise<void>;
};
const DEFAULTS: FeelConfig = { samples: 30, minGapMs: 400, spanMs: 200, rapidPresses: 200, rapidGapMs: 60, holdMs: 3000, random: Math.random, sleep };

/** A small seedable generator (mulberry32) so a test can pin the spacing. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Loadkit may be at most half a frame (8 ms at 60 Hz) slower than Steam on average (`compareLatency`'s default). */
const TOLERANCE_MS = 8;
/** Loadkit's intended repeat (`INITIAL_DELAY` and `REPEAT_EVERY` in src/main/gamepad/intent-state.ts), and how far a measured value may stray. */
const INITIAL_DELAY_MS = 400;
const REPEAT_EVERY_MS = 120;
const INITIAL_SLACK_MS = 50;
const REPEAT_SLACK_MS = 20;
/** The last repeat must come no later than one 60 Hz frame after the release. */
const STOP_WITHIN_MS = 17;
/** A press changes a frame of Loadkit's screen or Steam's home within this long, or the sample is a miss. */
const FRAME_WAIT_MS = 400;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;
const ms = (n: number) => `${round(n, 1)} ms`;
const sideTimings = (s: Stats) => ({ meanMs: round(s.mean), medianMs: round(s.median), p95Ms: round(s.p95) });

export function createFeel(timing: Partial<Timing> = {}, config: Partial<FeelConfig> = {}): Scenario {
  const t: Timing = { ...REAL_TIMING, ...timing };
  const cfg: FeelConfig = { ...DEFAULTS, ...config };
  return { id: 'feel', title: 'Feel and latency (spec 14-17)', timeoutMs: 15 * 60_000, run: (ctx) => runFeel(ctx, t, cfg) };
}
export const feel = createFeel();

type Side = { result: CheckResult; samples: number[] };
const pressGap = (cfg: FeelConfig) => cfg.minGapMs + cfg.random() * cfg.spanMs;

/**
 * Loadkit's side: each press to the first changed frame on gamescope's capture, measured exactly as Steam's side is. The
 * `frame` event Loadkit reports (two rAFs after it acted) and the acted press are kept as a breakdown of where the time went.
 */
async function loadkitSide(ctx: RunContext, t: Timing, cfg: FeelConfig, nodes: string[]): Promise<Side> {
  const id = 'feel.loadkit.latency';
  await warmUp(ctx, t);
  const sent: number[] = [];
  const samples: number[] = [];
  await ctx.h.request('capture.start');
  try {
    for (let i = 0; i < cfg.samples; i++) {
      const { at } = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: i % 2 === 0 ? 'down' : 'up' });
      sent.push(at);
      const changed = await ctx.h.request<CaptureChange>('capture.firstChange', { afterAt: at, timeoutMs: FRAME_WAIT_MS }, FRAME_WAIT_MS + 5000);
      if (changed.at !== null) samples.push(changed.at - at);
      await cfg.sleep(pressGap(cfg));
    }
  } finally {
    await ctx.h.request('capture.stop').catch(() => {});
  }
  const missed = cfg.samples - samples.length;
  if (samples.length === 0 || missed > 0) {
    return { samples, result: await failed(ctx, id, `${missed} of ${cfg.samples} presses changed no frame of Loadkit's screen within ${FRAME_WAIT_MS} ms`, { since: sent[0]! }) };
  }
  await cfg.sleep(t.settleMs);
  const actedMs: number[] = [];
  const frameMs: number[] = [];
  const log = ctx.h.channelLog();
  sent.forEach((at, i) => {
    const until = sent[i + 1] ?? Infinity;
    const acted = suitePresses(ctx, nodes, at, until).find((e) => e.fate === 'acted');
    if (!acted) return;
    actedMs.push(acted.at - at);
    const frame = log.find((e) => e.t === 'frame' && e.at >= acted.at && e.at < until);
    if (frame) frameMs.push(frame.at - at);
  });
  const stats = latencyStats(samples);
  const breakdown = {
    ...(actedMs.length > 0 ? { actedMeanMs: round(latencyStats(actedMs).mean) } : {}),
    ...(frameMs.length > 0 ? { frameMeanMs: round(latencyStats(frameMs).mean) } : {}),
  };
  const timings = { ...sideTimings(stats), ...breakdown };
  const parts = [breakdown.actedMeanMs !== undefined ? `acted after ${ms(breakdown.actedMeanMs)}` : null, breakdown.frameMeanMs !== undefined ? `frame event after ${ms(breakdown.frameMeanMs)}` : null].filter(Boolean);
  return {
    samples,
    result: check(id, 'pass', `${cfg.samples} presses: mean ${ms(stats.mean)}, median ${ms(stats.median)}, p95 ${ms(stats.p95)} to the changed frame${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`, { timings }),
  };
}

/** Steam's side: each press to the first changed frame of Steam's home. Loadkit is not running. */
async function steamSide(ctx: RunContext, t: Timing, cfg: FeelConfig): Promise<Side> {
  const id = 'feel.steam.latency';
  const samples: number[] = [];
  let first: number | null = null;
  await warmUp(ctx, t);
  await ctx.h.request('capture.start');
  try {
    for (let i = 0; i < cfg.samples; i++) {
      const { at } = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: i % 2 === 0 ? 'down' : 'up' });
      first ??= at;
      const changed = await ctx.h.request<CaptureChange>('capture.firstChange', { afterAt: at, timeoutMs: FRAME_WAIT_MS }, FRAME_WAIT_MS + 5000);
      if (changed.at !== null) samples.push(changed.at - at);
      await cfg.sleep(pressGap(cfg));
    }
  } finally {
    await ctx.h.request('capture.stop').catch(() => {});
  }
  const missed = cfg.samples - samples.length;
  if (samples.length === 0 || missed > 0) {
    return { samples, result: await failed(ctx, id, `${missed} of ${cfg.samples} presses changed no frame of Steam's home within ${FRAME_WAIT_MS} ms`, { since: first ?? recently(ctx) }) };
  }
  const stats = latencyStats(samples);
  return { samples, result: check(id, 'pass', `${cfg.samples} presses: mean ${ms(stats.mean)}, median ${ms(stats.median)}, p95 ${ms(stats.p95)} to the changed frame`, { timings: sideTimings(stats) }) };
}

function compare(ctx: RunContext, l: Side, s: Side): CheckResult {
  const id = 'feel.vsSteam';
  if (l.result.status !== 'pass' || s.result.status !== 'pass') {
    return check(id, 'fail', `not compared: ${[l, s].filter((x) => x.result.status !== 'pass').map((x) => x.result.id).join(' and ')} did not produce ${l.result.status !== 'pass' && s.result.status !== 'pass' ? 'their' : 'its'} full set of samples`);
  }
  const c = compareLatency(l.samples, s.samples, TOLERANCE_MS);
  const delta = c.loadkit.mean - c.steam.mean;
  const timings = { loadkitMeanMs: round(c.loadkit.mean), steamMeanMs: round(c.steam.mean), deltaMs: round(delta) };
  ctx.extras.latency = { loadkit: c.loadkit, steam: c.steam };
  return check(id, c.pass ? 'pass' : 'fail',
    `Loadkit's mean ${ms(c.loadkit.mean)} is ${ms(delta)} ${delta >= 0 ? 'above' : 'below'} Steam's ${ms(c.steam.mean)} (limit ${TOLERANCE_MS} ms above)`, { timings });
}

/** Hold `down` for 3 s: the first repeat after Loadkit's initial delay, then at its repeat rate, and none after the release. */
async function repeatCheck(ctx: RunContext, t: Timing, cfg: FeelConfig, nodes: string[]): Promise<CheckResult> {
  const id = 'feel.repeat';
  // The helper lets go by itself after `holdMs` and, asked to `waitUp`, answers when it has: with the time the key really went up.
  const { at, upAt } = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: 'down', holdMs: cfg.holdMs, waitUp: true }, cfg.holdMs + 10_000);
  const releaseAt = upAt ?? at + cfg.holdMs;
  await cfg.sleep(t.settleMs);
  const acted = suitePresses(ctx, nodes, at).filter((e) => e.fate === 'acted');
  const problems: string[] = [];
  const gaps = acted.slice(1).map((e, i) => e.at - acted[i]!.at);
  let initial = NaN;
  let every = NaN;
  if (acted.length < 3) problems.push(`only ${acted.length} acted presses in a ${cfg.holdMs} ms hold`);
  else {
    initial = gaps[0]!;
    every = latencyStats(gaps.slice(1)).median;
    if (Math.abs(initial - INITIAL_DELAY_MS) > INITIAL_SLACK_MS) problems.push(`the first repeat came ${ms(initial)} after the press (intended ${INITIAL_DELAY_MS} ms)`);
    if (Math.abs(every - REPEAT_EVERY_MS) > REPEAT_SLACK_MS) problems.push(`it repeats every ${ms(every)} (intended ${REPEAT_EVERY_MS} ms)`);
  }
  const last = acted.at(-1);
  if (last && last.at > releaseAt + STOP_WITHIN_MS) problems.push(`it kept repeating until ${ms(last.at - releaseAt)} after the release (limit ${STOP_WITHIN_MS} ms)`);
  if (problems.length > 0) return failed(ctx, id, problems.join('; '), { since: at });
  return check(id, 'pass', `${acted.length} repeats: first after ${ms(initial)}, then every ${ms(every)}; the last ${ms(Math.max(0, last!.at - releaseAt))} from the release`,
    { timings: { initialDelayMs: round(initial), repeatMs: round(every), repeats: acted.length } });
}

/**
 * For each scheduled press, how many acted presses fall in its own window (from its time to the next press's): none is a drop,
 * more than one a double. A total of 200 cannot hide a drop and a double that cancel out. `acted` presses before the first
 * scheduled one belong to no window.
 */
export function windowVerdict(sent: number[], acted: number[]): { dropped: number[]; doubled: number[] } {
  const dropped: number[] = [];
  const doubled: number[] = [];
  sent.forEach((at, i) => {
    const until = sent[i + 1] ?? Infinity;
    const n = acted.filter((x) => x >= at && x < until).length;
    if (n === 0) dropped.push(i);
    else if (n > 1) doubled.push(i);
  });
  return { dropped, doubled };
}

const listed = (indexes: number[]) => `${indexes.slice(0, 5).map((i) => i + 1).join(', ')}${indexes.length > 5 ? ', …' : ''}`;

/** Alternating `up` and `down` `rapidGapMs` apart (timed on the device from the first press): the channel must show each acted exactly once, in its own window. */
async function rapidCheck(ctx: RunContext, t: Timing, cfg: FeelConfig, nodes: string[]): Promise<CheckResult> {
  const id = 'feel.rapid';
  const first = (await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: 'up' })).at;
  const sent = [first];
  for (let i = 1; i < cfg.rapidPresses; i++) {
    sent.push((await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: i % 2 === 0 ? 'up' : 'down', at: first + i * cfg.rapidGapMs })).at);
  }
  await cfg.sleep(t.settleMs);
  const inWindow = ctx.h.channelLog().filter((e): e is Press => e.t === 'press' && e.fate === 'acted' && e.at >= first);
  // Real pads' presses are not ours; one from a device the suite never plugged in is an error in its own right.
  const unexpected = inWindow.filter((e) => whose(e, nodes, ctx.realPads) === 'other');
  const mine = suitePresses(ctx, nodes, first).filter((e) => e.fate === 'acted');
  const seen = [...new Set(mine.flatMap((e) => e.node?.split(',') ?? []))].sort();
  const { dropped, doubled } = windowVerdict(sent, mine.map((e) => e.at));
  const problems: string[] = [];
  if (mine.length !== cfg.rapidPresses) {
    const diff = mine.length - cfg.rapidPresses;
    problems.push(`${mine.length} acted presses, expected ${cfg.rapidPresses} (${diff > 0 ? `${diff} doubled` : `${-diff} dropped`}; nodes seen: ${seen.join(', ') || 'none'})`);
  }
  // Counted per press, so a drop and a double that cancel out in the total still fail.
  if (dropped.length > 0) problems.push(`${dropped.length} dropped (presses ${listed(dropped)} had no acted press in their window)`);
  if (doubled.length > 0) problems.push(`${doubled.length} doubled (presses ${listed(doubled)} were acted on more than once)`);
  if (unexpected.length > 0) problems.push(`${unexpected.length} acted presses came from unexpected nodes: ${[...new Set(unexpected.map((e) => e.node))].join(', ')}`);
  if (problems.length > 0) return failed(ctx, id, problems.join('; '), { since: first });
  return check(id, 'pass', `${mine.length} presses ${cfg.rapidGapMs} ms apart each acted exactly once${seen.length > 0 ? ` (nodes ${seen.join(', ')})` : ''}`);
}

/** Every check, in report order: what an aborted run reports as not run. */
const ALL_IDS = ['feel.loadkit.latency', 'feel.steam.latency', 'feel.vsSteam', 'feel.repeat', 'feel.rapid'];

async function runFeel(base: RunContext, t: Timing, cfg: FeelConfig): Promise<CheckResult[]> {
  await assertIdle(base);
  // Every press below is on Loadkit's home, where one wrong press can start a game: the launch lock is set for all of it.
  return withLaunchLock(base, () => runLocked(base, t, cfg));
}

async function runLocked(base: RunContext, t: Timing, cfg: FeelConfig): Promise<CheckResult[]> {
  /** The context the scenario presses through: the tripwire watches every press once Loadkit is up. */
  let ctx = base;
  /** Set by the first refusal or tripwire hit: nothing else is pressed and the checks left are reported as not run. */
  let tripped: { id: string; error: LaunchTripped } | null = null;
  const guard = async <T>(id: string, fn: () => Promise<T>, resultOf: (v: T) => CheckResult, onError: (r: CheckResult) => T): Promise<T> => {
    let own: T | undefined;
    try {
      own = await fn();
      await ctx.launchSafety?.check(); // after the check's own settling, so a launch a late press started is seen
      return own;
    } catch (e) {
      if (e instanceof ChannelNotReachableError) throw e;
      if (e instanceof LaunchTripped) {
        tripped = { id, error: e };
        return onError(await tripResult(base, id, e, own === undefined ? undefined : resultOf(own)));
      }
      return onError(await failed(base, id, message(e), { since: recently(base) }));
    }
  };
  const side = { resultOf: (s: Side) => s.result, onError: (result: CheckResult): Side => ({ result, samples: [] }) };
  const plain = { resultOf: (r: CheckResult) => r, onError: (r: CheckResult) => r };
  const skip = (id: string): CheckResult => check(id, 'skipped', NO_STEAM_PAD);
  const pad = await plug(base, base.steamModel ?? FALLBACK_MODEL, base.tag);
  const nodes = nodesOf(pad);
  let done: CheckResult[] = [];
  try {
    const lk = await startLoadkit(base, t);
    // Before any press: a Loadkit that cannot hold the lock must not be pressed at all.
    requireLaunchLock(lk.hello, 'feel');
    ctx = guardPresses(base, await armSafety(base, lk.pid));
    const loadkit = await guard('feel.loadkit.latency', () => loadkitSide(ctx, t, cfg, nodes), side.resultOf, side.onError);
    const repeat = tripped ? null : await guard('feel.repeat', () => repeatCheck(ctx, t, cfg, nodes), plain.resultOf, plain.onError);
    const rapid = tripped || !repeat ? null : await guard('feel.rapid', () => rapidCheck(ctx, t, cfg, nodes), plain.resultOf, plain.onError);
    done = [loadkit.result, ...(repeat ? [repeat] : []), ...(rapid ? [rapid] : [])];

    if (!tripped && base.steamModel === null) return [loadkit.result, skip('feel.steam.latency'), skip('feel.vsSteam'), repeat!, rapid!];
    if (!tripped) {
      // Steam's home is measured with Loadkit not running.
      await stopAll(base.h, [LOADKIT_PROCESS]);
      const steamFront = await waitForSteam(base, lk.pid, t);
      const steam = !steamFront
        ? { samples: [], result: check('feel.steam.latency', 'fail', "Steam's home never took focus after Loadkit stopped") }
        : await guard<Side>('feel.steam.latency', () => steamSide(ctx, t, cfg), side.resultOf, side.onError);
      done.push(steam.result);
      if (!tripped) return [loadkit.result, steam.result, compare(base, loadkit, steam), repeat!, rapid!];
    }
  } finally {
    // The game first (only our own processes can be signalled), then Loadkit, so Steam's home is what is left in front.
    const hit = tripped as { id: string; error: LaunchTripped } | null;
    if (hit) {
      const note = await stopLaunched(base);
      const r = done.find((x) => x.id === hit.id);
      if (r) r.detail += `; ${note}`;
    }
    await unplug(base, base.tag).catch(() => {});
    await stopAll(base.h, [LOADKIT_PROCESS]).catch(() => {});
  }
  // Only reached after a refusal or a tripwire hit: what ran, the failure, and the rest as not run.
  const hit = tripped as unknown as { id: string; error: LaunchTripped };
  return [...done, ...notRun(ALL_IDS, done, `${hit.id} ended the scenario (${hit.error.kind === 'refused' ? 'a launch was refused' : 'the tripwire fired'}), so nothing else was pressed`)]
    .sort((x, y) => ALL_IDS.indexOf(x.id) - ALL_IDS.indexOf(y.id));
}
