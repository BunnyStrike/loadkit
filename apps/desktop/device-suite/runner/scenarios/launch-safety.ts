// Keeps the scenarios that press buttons on Loadkit's home (models, feel) from starting a game.
//
// The first device runs launched a real game twice: a fake pad's face buttons were mapped wrong, and one press
// on Home's Resume tile relaunched the last game. Judging a press after it landed cannot prevent that, so:
//
//  1. a launch lock: the helper makes `<userData>/test-channel-no-launch` before the first press and removes it
//     in a finally, and a Loadkit that has the lock refuses every launch and reports `launchBlocked`;
//  2. a check that this Loadkit has the lock at all (its `hello` lists `launchLock`), made before any press;
//  3. a tripwire after the presses, for a lock that did not hold: a new `rungameid` in Steam's log, a running game process
//     (`RUNNING_GAME_PROCESS`, Proton games included), or gamescope's focus on something that is neither Loadkit nor Steam's UI.
//
// Either a refusal or a tripwire hit ends the whole scenario: the check that was running fails with the evidence,
// the checks after it are reported as not run, the launched game (if any) is stopped, and the scenario's own
// finally puts the rest back. Handoff and crash scenarios launch games on purpose and never take the lock.
import { LOADKIT_STEAM_APP_ID, RUNNING_GAME_PROCESS, type RunContext } from '../context';
import { stopAll } from '../cleanup';
import type { ChannelHello, FocusInfo, HelperClient, ProcFindResult, SteamLogMark, SteamLogSince } from '../helper-client';
import type { CheckResult } from '../results';
import { check, describeFocus, failed, fmt } from './observe';
import { OWN_LAUNCH_URL, find, recently, steamMark } from './handoffs';

/** What `hello.features` lists when Loadkit has the launch lock (src/shared/test-channel.ts). */
export const LAUNCH_LOCK_FEATURE = 'launchLock';
/** gamescope's app id for Steam's own UI. */
export const STEAM_UI_APP = 769;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A refusal or a tripwire hit. Thrown out of the press that found it; the scenario turns it into the failing check and ends. */
export class LaunchTripped extends Error {
  constructor(
    readonly kind: 'refused' | 'tripwire',
    readonly detail: string,
    readonly since: number,
    readonly mark: SteamLogMark,
  ) {
    super(detail);
    this.name = 'LaunchTripped';
  }
}

/** Refuses to go on against a Loadkit that cannot hold the lock: with no lock, one wrong press can start a game. */
export function requireLaunchLock(hello: ChannelHello['hello'], scenario: string): void {
  if (hello.features?.includes(LAUNCH_LOCK_FEATURE)) return;
  throw new Error(
    `${scenario} presses buttons on Loadkit's home, where one wrong press can start a game, and this Loadkit build has no launch lock ` +
      `(its hello lists ${hello.features && hello.features.length > 0 ? hello.features.join(', ') : 'no features'}, not ${LAUNCH_LOCK_FEATURE}); nothing was pressed. Use a build with the launch lock.`,
  );
}

/** Runs `body` with the lock set, and clears it afterwards whatever happens. A lock that cannot be cleared is an error only when `body` had none to report (the run's cleanup removes the file in any case). */
export async function withLaunchLock<T>(ctx: Pick<RunContext, 'h'>, body: () => Promise<T>): Promise<T> {
  await ctx.h.request('nolaunch.set');
  let result: T;
  try {
    result = await body();
  } catch (e) {
    await clearQuietly(ctx);
    throw e;
  }
  try {
    await ctx.h.request('nolaunch.clear');
  } catch {
    await ctx.h.request('nolaunch.clear'); // once more; the scenario that follows must start with the lock clear
  }
  return result;
}
const clearQuietly = (ctx: Pick<RunContext, 'h'>) => ctx.h.request('nolaunch.clear').catch(() => ctx.h.request('nolaunch.clear')).catch(() => {});

/** Watches for a launch that should not have happened. One per scenario run, armed once Loadkit is up. */
export interface LaunchSafety {
  /** Looks now (waits for any look already under way); throws `LaunchTripped` on a hit, and keeps throwing after one. */
  check(): Promise<void>;
  /** Starts a look without waiting for it (for presses scheduled 60 ms apart); at most one is under way. */
  watch(): void;
  /** Throws if a look that has finished found something. */
  poll(): void;
}

export async function armSafety(ctx: RunContext, loadkitPid: number): Promise<LaunchSafety> {
  const mark = await steamMark(ctx);
  const logStart = ctx.h.channelLog().length;
  let tripped: LaunchTripped | null = null;
  let underWay: Promise<void> | null = null;

  const trip = (kind: LaunchTripped['kind'], detail: string) => {
    tripped ??= new LaunchTripped(kind, detail, recently(ctx), mark);
  };
  const look = async (): Promise<void> => {
    const blocked = ctx.h.channelLog().slice(logStart).filter((e) => e.t === 'launchBlocked');
    if (blocked.length > 0) {
      return trip('refused', `Loadkit refused a launch while the lock was set (${blocked.map(fmt).join('; ')}): something the suite pressed tried to start ${blocked.map((e) => (e as { what: string }).what).join(', ')}`);
    }
    const since = await ctx.h.request<SteamLogSince>('steamlog.since', mark);
    const url = since.urls.find((u) => /rungameid/.test(u) && !OWN_LAUNCH_URL.test(u));
    if (url !== undefined) return trip('tripwire', `new ExecuteSteamURL ${url}: a game was started although the launch lock was set`);
    // A game that is up but has no window in front yet, logged no URL, or was started by Loadkit itself: its process shows it at once.
    const running = (await ctx.h.request<ProcFindResult>('proc.find', { pattern: RUNNING_GAME_PROCESS })).pids;
    if (running.length > 0) return trip('tripwire', `a game process is running although the launch lock was set (pid ${running.join(', ')})`);
    const f = await ctx.h.request<FocusInfo>('focus.read');
    if (f.app !== null && f.app !== STEAM_UI_APP && f.app !== Number(LOADKIT_STEAM_APP_ID) && f.pid !== loadkitPid) {
      trip('tripwire', `focus is app ${f.app} (${describeFocus(f)}), neither Loadkit (pid ${loadkitPid}) nor Steam's UI (app ${STEAM_UI_APP}): a game has the pad`);
    }
  };
  const start = (): Promise<void> => {
    const p = look();
    underWay = p;
    const done = () => { if (underWay === p) underWay = null; };
    p.then(done, done);
    return p;
  };
  const poll = () => {
    if (tripped) throw tripped;
  };
  return {
    poll,
    watch() {
      if (underWay || tripped) return;
      // A look that fails (the helper) is not a hit; the next explicit check meets the same error.
      start().catch(() => {});
    },
    async check() {
      poll();
      if (underWay) await underWay.catch(() => {});
      poll();
      await start();
      poll();
    },
  };
}

/**
 * The context scenarios run on while the lock is set: every `pad.press` through it first asks the safety (so nothing
 * is pressed after a hit), and starts a look after it. A press scheduled for a given time (`at`) only polls, so the
 * 60 ms spacing of the rapid presses does not wait on round trips.
 */
export function guardPresses(ctx: RunContext, safety: LaunchSafety): RunContext {
  const h = ctx.h;
  const guarded: HelperClient = {
    ...h,
    async request<T>(op: string, args?: object, timeoutMs?: number): Promise<T> {
      if (op !== 'pad.press') return h.request<T>(op, args, timeoutMs);
      if ((args as { at?: number } | undefined)?.at !== undefined) safety.poll();
      else await safety.check();
      const r = await h.request<T>(op, args, timeoutMs);
      safety.watch();
      return r;
    },
  };
  return { ...ctx, h: guarded, launchSafety: safety };
}

/** What a hit did to the check that was running: its failure, with the channel, Steam's log, focus and a screenshot at the time of the hit. */
export async function tripResult(ctx: RunContext, id: string, trip: LaunchTripped, own?: CheckResult, model?: string | null): Promise<CheckResult> {
  const prior = own && own.status === 'fail' ? `; the check itself had found: ${own.detail}` : '';
  const notes = [`launch ${trip.kind === 'refused' ? 'refused by the lock' : 'caught by the tripwire'}: ${trip.detail}`];
  return failed(ctx, id, `${trip.detail}${prior}`, { since: trip.since, mark: trip.mark, notes, model });
}

/** Did this check fail because the launch lock refused a launch or the tripwire caught one? Such a run is never rerun: a second try could only press more. */
export const isLaunchTrip = (r: CheckResult): boolean =>
  r.status === 'fail' && (r.evidence ?? []).some((line) => line.startsWith('launch refused by the lock:') || line.startsWith('launch caught by the tripwire:'));

/** Stops any game that is running (only our own processes can be signalled) and says so. Never throws. */
export async function stopLaunched(ctx: RunContext): Promise<string> {
  try {
    const pids = await find(ctx, RUNNING_GAME_PROCESS);
    if (pids.length === 0) return 'no game was running';
    await stopAll(ctx.h, [RUNNING_GAME_PROCESS]);
    const left = (await ctx.h.request<ProcFindResult>('proc.find', { pattern: RUNNING_GAME_PROCESS })).pids;
    return left.length === 0 ? `stopped the game (pid ${pids.join(', ')})` : `tried to stop the game (pid ${pids.join(', ')}) but pid ${left.join(', ')} is still running`;
  } catch (e) {
    return `could not stop the game: ${message(e)}`;
  }
}

/** The checks a scenario did not get to after an abort: failed with the reason, or skipped when they would have been anyway. */
export function notRun(ids: string[], done: CheckResult[], because: string, skip: (id: string) => string | null = () => null): CheckResult[] {
  return ids
    .filter((id) => !done.some((r) => r.id === id))
    .map((id) => {
      const why = skip(id);
      return why === null ? check(id, 'fail', `not run: ${because}`) : check(id, 'skipped', why);
    });
}

