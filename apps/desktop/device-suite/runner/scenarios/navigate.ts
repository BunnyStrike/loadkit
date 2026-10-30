// Moves Loadkit's selection to a target with the fake pad, reading where it is from the test channel.
import type { TestChannelEvent } from '../../../src/shared/test-channel';
import type { RunContext } from '../context';

export type NavTarget = {
  /** The route Loadkit must be on (`nav.route`). Top-bar tabs are reached with the bumper; other routes are not navigated to. */
  route?: string;
  /** Matched against the focused Norigin key (`nav.focus`) and against the focused element's label (`nav.label`: its aria-label, title or text); either matches. */
  focusMatches: RegExp;
  /**
   * An open dropdown's option keys, top to bottom. The walk steps from the selected option straight to the target and no further:
   * a press past either end leaves the list, which closes it.
   */
  list?: readonly string[];
  /**
   * A toolbar's keys, left to right (keys that are not always shown included). The walk goes up or down into the row, then
   * steps along it straight to the target, instead of scanning everything above it from the top-left corner.
   */
  row?: readonly string[];
  /**
   * The step that finds the game's own tile: walking the whole grid without it means "not in the library". The walk goes down
   * into the grid first and scans only the grid, so a long toolbar above it costs no presses.
   */
  tile?: boolean;
};

export class CannotReachError extends Error {
  /** The route Loadkit was on when the walk gave up, so a caller can tell "not in this list" from "never got to the list". */
  constructor(target: NavTarget, why: string, readonly route: string | null = null) {
    super(`cannot reach ${target.route ? `${target.route}:` : ''}${target.focusMatches} (${why})`);
    this.name = 'CannotReachError';
  }
}

/**
 * Loadkit's report of where a press took the selection never came. Nothing the walk reads after that can be trusted (it could
 * be one press behind, and an A follows a match), so the walk stops. It is never "not in the library".
 */
export class NoReportError extends Error {
  constructor(target: NavTarget, why: string) {
    super(`no settled report while walking to ${target.route ? `${target.route}:` : ''}${target.focusMatches} (${why})`);
    this.name = 'NoReportError';
  }
}

/** The top bar's bumper stops, in order (`lib/tabs.ts`); `rb` goes to the next one and wraps. */
export const TABS = ['library', 'games', 'apps', 'guides'];
/** How many B presses may back out of a page to reach a top-bar tab. */
const MAX_BACKS = 3;
/** How many up or down presses may take the selection into a toolbar or into the grid below it. */
const MAX_ENTER = 8;
/** A grid tile's key: Norigin's automatic key (Games.tsx GameTile has no focusKey of its own). */
const TILE_KEY = /^sn:focusable-item-\d+$/;
/** Loadkit's renderer re-reports `nav` 350 ms after a press (FOCUS_SETTLE_MS), so wait a little longer before reading. */
export const NAV_SETTLE_MS = 400;
/**
 * When Loadkit's renderer reports where an acted press took the selection (navTrace FOCUS_SETTLE_MS). Its report at the press
 * itself still names the selection the press started from, so until this one is relayed a move looks like an edge.
 */
export const NAV_REPORT_MS = 350;
/** How long past the settle to wait for that report: the relay over SSH has delivered it more than 50 ms late. */
const REPORT_WAIT_MS = 1500;
/**
 * How much earlier than NAV_REPORT_MS after its press a settled report may be stamped. Loadkit's main process stamps both as
 * they arrive from the renderer, so a press held up on the way shortens the gap; measured on the device (2026-10-29, 219
 * walker presses) it was 348.8-452.8 ms.
 */
const REPORT_EARLY_MS = 30;

type Press = Extract<TestChannelEvent, { t: 'press' }>;

type Nav = Extract<TestChannelEvent, { t: 'nav' }>;
type Dir = 'up' | 'down' | 'left' | 'right';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The latest `nav` the channel has relayed, or null before any. */
export function lastNav(log: TestChannelEvent[]): Nav | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]!;
    if (e.t === 'nav') return e;
  }
  return null;
}

/** Whether Loadkit's latest report has the selection on `target` (by key or label, on its route; a tile step only on a tile). */
export function isAt(log: TestChannelEvent[], target: NavTarget): boolean {
  const n = lastNav(log);
  if (!n || (target.route !== undefined && n.route !== target.route)) return false;
  if (target.tile && (n.focus === null || !TILE_KEY.test(n.focus))) return false;
  return (n.focus !== null && target.focusMatches.test(n.focus)) || (n.label !== undefined && target.focusMatches.test(n.label));
}

/**
 * Walks the selection to the target: B presses back to a top-bar tab and then bumper presses until the route is right (for a tab route),
 * then up and left to the top-left corner, then a raster scan that visits every focusable a grid
 * or list has. Gives up with `cannot reach <target>` after `maxPresses` presses, or when the scan
 * runs off the bottom.
 */
export async function navigateTo(
  ctx: Pick<RunContext, 'h' | 'tag'> & Partial<Pick<RunContext, 'realPads'>>,
  target: NavTarget,
  maxPresses = 40,
  opts: { settleMs?: number; reportWaitMs?: number; after?: number } = {},
): Promise<void> {
  const settleMs = opts.settleMs ?? NAV_SETTLE_MS;
  const reportWaitMs = opts.reportWaitMs ?? REPORT_WAIT_MS;
  let presses = 0;
  const here = () => lastNav(ctx.h.channelLog());
  const at = () => {
    const n = here();
    return { route: n?.route ?? null, focus: n?.focus ?? null, label: n?.label ?? null };
  };
  const matched = () => isAt(ctx.h.channelLog(), target);
  const fail = (why: string) => new CannotReachError(target, why, at().route);
  // A real pad's press is someone else's; only the suite's pad (or one the channel names no node for) is waited on.
  const real = (e: Press) => !!e.node && e.node.split(',').every((n) => ctx.realPads?.some((p) => p.node === n));
  // Waits for Loadkit's report of where the press whose key went down at `downAt` took the selection: the nav it sends
  // NAV_REPORT_MS after acting on it. Loadkit stamps events as it gets them, so that press's own is acted at `downAt` or
  // later and anything older belongs to an earlier press. Every press that reaches Loadkit is reported (acted, folded or
  // held), so no report in time means the walk cannot know where it is: throw rather than read a stale one.
  const reported = async (downAt: number, what: string) => {
    const deadline = Date.now() + reportWaitMs;
    for (;;) {
      const log = ctx.h.channelLog();
      const mine = log.filter((e): e is Press => e.t === 'press' && e.at >= downAt && !real(e));
      const acted = mine.filter((e) => e.fate === 'acted');
      const last = acted[acted.length - 1];
      if (last && log.some((e) => e.t === 'nav' && e.at >= last.at + NAV_REPORT_MS - REPORT_EARLY_MS)) return;
      // The game gate held it (Loadkit not in front yet): nothing moved, and no report is coming.
      if (!last && mine.some((e) => e.fate === 'held')) return;
      if (Date.now() >= deadline) {
        throw new NoReportError(target, `${last ? 'no report of where' : 'Loadkit did not act on'} the ${what} press at ${downAt}, last at ${JSON.stringify(at())}`);
      }
      await sleep(20);
    }
  };
  const press = async (button: Dir | 'rb' | 'b') => {
    if (presses >= maxPresses) throw fail(`gave up after ${maxPresses} presses, at ${JSON.stringify(at())}`);
    presses++;
    const { at: downAt } = await ctx.h.request<{ at: number }>('pad.press', { tag: ctx.tag, button });
    await sleep(settleMs);
    await reported(downAt, button);
  };

  // The press made just before this walk (the A that opened a page) may still have its report on the way: wait for it. With no
  // such press, the last one this Loadkit acted on (since its hello: an earlier Loadkit's never reports again) is waited for.
  if (opts.after !== undefined) await reported(opts.after, 'previous');
  else {
    const log = ctx.h.channelLog();
    let start = 0;
    for (let i = log.length - 1; i >= 0; i--) if (log[i]!.t === 'hello') { start = i; break; }
    const acted = log.slice(start).filter((e): e is Press => e.t === 'press' && e.fate === 'acted' && !real(e));
    const last = acted[acted.length - 1];
    if (last) await reported(last.at, 'last');
  }
  if (matched()) return;
  if (at().route === null) throw fail('Loadkit has reported no selection yet');

  if (target.route !== undefined && TABS.includes(target.route)) {
    // A page opened from a tab (a game's details, where Loadkit comes back to after a game quits) has its own tabs on the
    // bumper, so back out to a top-bar tab first. B only goes back on those pages; it is never pressed on a tab.
    for (let i = 0; i < MAX_BACKS && !TABS.includes(at().route ?? ''); i++) await press('b');
    if (!TABS.includes(at().route ?? '')) throw fail(`route stayed ${at().route}`);
    for (let i = 0; i < TABS.length + 1 && at().route !== target.route; i++) await press('rb');
    if (at().route !== target.route) throw fail(`route stayed ${at().route}`);
    if (matched()) return;
  } else if (target.route !== undefined && at().route !== target.route) {
    throw fail(`on route ${at().route}, which a d-pad cannot change`);
  }

  if (target.list) {
    const index = (key: string | null) => (key === null ? -1 : target.list!.indexOf(key));
    const goal = target.list.findIndex((k) => target.focusMatches.test(k));
    if (goal === -1) throw fail('not in the list');
    while (!matched()) {
      const here = index(at().focus);
      if (here === -1) throw fail(`the list is not open, at ${at().focus}`);
      await press(goal > here ? 'down' : 'up');
      if (index(at().focus) === here) throw fail(`the selection did not move from ${at().focus}`);
    }
    return;
  }

  // Presses `dir` until `inside` holds for the selection; false when it stops moving or runs out of presses first.
  const enter = async (dir: Dir, inside: (key: string | null) => boolean): Promise<boolean> => {
    for (let i = 0; i < MAX_ENTER && !inside(at().focus); i++) {
      const before = at().focus;
      await press(dir);
      if (at().focus === before) break;
    }
    return inside(at().focus);
  };

  if (target.row) {
    const index = (key: string | null) => (key === null ? -1 : target.row!.indexOf(key));
    const goal = target.row.findIndex((k) => target.focusMatches.test(k));
    if (goal === -1) throw fail('not in the row');
    const inRow = (key: string | null) => index(key) !== -1;
    if (!(await enter('up', inRow)) && !(await enter('down', inRow))) throw fail(`did not reach the row, at ${at().focus}`);
    while (!matched()) {
      const here = index(at().focus);
      if (here === -1) throw fail(`left the row, at ${at().focus}`);
      await press(goal > here ? 'right' : 'left');
      if (index(at().focus) === here) throw fail(`the selection did not move from ${at().focus}`);
    }
    return;
  }

  if (target.tile) {
    // Into the grid, then to its left edge; the raster below only goes right, left and down, so it stays in the grid.
    const isTile = (key: string | null) => key !== null && TILE_KEY.test(key);
    if (!isTile(at().focus) && !(await enter('down', isTile))) throw fail(`no tiles shown, at ${at().focus}`);
    if (matched()) return;
    for (;;) {
      const before = at().focus;
      await press('left');
      if (matched()) return;
      if (at().focus === before || !isTile(at().focus)) break;
    }
  } else {
    // To the top-left corner: a direction that does not move the selection means that edge.
    for (const dir of ['up', 'left'] as const) {
      for (;;) {
        const before = at().focus;
        await press(dir);
        if (matched()) return;
        if (at().focus === before) break;
      }
    }
  }

  // A raster scan: along the row to its right edge, one step down, back to the left edge (a step down
  // can land mid-row), then along that row, and so on.
  const edge = async (dir: 'left' | 'right') => {
    for (;;) {
      const before = at().focus;
      await press(dir);
      if (matched()) return true;
      if (at().focus === before) return false;
    }
  };
  for (;;) {
    if (await edge('right')) return;
    const row = at().focus;
    await press('down');
    if (matched()) return;
    if (at().focus === row) throw fail(`no more focusables, last at ${row}`);
    if (await edge('left')) return;
  }
}
