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

/**
 * Walks the selection to the target: B presses back to a top-bar tab and then bumper presses until the route is right (for a tab route),
 * then up and left to the top-left corner, then a raster scan that visits every focusable a grid
 * or list has. Gives up with `cannot reach <target>` after `maxPresses` presses, or when the scan
 * runs off the bottom.
 */
export async function navigateTo(
  ctx: Pick<RunContext, 'h' | 'tag'>,
  target: NavTarget,
  maxPresses = 40,
  opts: { settleMs?: number; reportWaitMs?: number } = {},
): Promise<void> {
  const settleMs = opts.settleMs ?? NAV_SETTLE_MS;
  const reportWaitMs = opts.reportWaitMs ?? REPORT_WAIT_MS;
  let presses = 0;
  const here = () => lastNav(ctx.h.channelLog());
  const at = () => {
    const n = here();
    return { route: n?.route ?? null, focus: n?.focus ?? null, label: n?.label ?? null };
  };
  const matched = () => {
    const { route, focus, label } = at();
    const hit = (focus !== null && target.focusMatches.test(focus)) || (label !== null && target.focusMatches.test(label));
    return (target.route === undefined || route === target.route) && hit;
  };
  const fail = (why: string) => new CannotReachError(target, why, at().route);
  const press = async (button: Dir | 'rb' | 'b') => {
    if (presses >= maxPresses) throw fail(`gave up after ${maxPresses} presses, at ${JSON.stringify(at())}`);
    presses++;
    const from = ctx.h.channelLog().length;
    await ctx.h.request('pad.press', { tag: ctx.tag, button });
    await sleep(settleMs);
    await reported(from);
  };
  // Waits, for a while, for the report of where the press Loadkit acted on (logged from `from` on) took the selection. A press
  // Loadkit held, folded or never saw gets no such report, so nothing is waited for then.
  const reported = async (from: number) => {
    const deadline = Date.now() + reportWaitMs;
    for (;;) {
      const since = ctx.h.channelLog().slice(from);
      const acted = since.find((e) => e.t === 'press' && e.fate === 'acted');
      if (!acted || since.some((e) => e.t === 'nav' && e.at >= acted.at + NAV_REPORT_MS - 10) || Date.now() >= deadline) return;
      await sleep(20);
    }
  };

  // A press made before this walk (the A that opened a page) may still have its report on the way.
  const log = ctx.h.channelLog();
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]!;
    if (e.t === 'press' && e.fate === 'acted') {
      await reported(i);
      break;
    }
  }
  if (matched()) return;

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
