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
  /** The step that finds the game's own tile: walking the whole list without it means "not in the library". */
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
/** Loadkit's renderer re-reports `nav` 350 ms after a press (FOCUS_SETTLE_MS), so wait a little longer before reading. */
export const NAV_SETTLE_MS = 400;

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
  opts: { settleMs?: number } = {},
): Promise<void> {
  const settleMs = opts.settleMs ?? NAV_SETTLE_MS;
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
    await ctx.h.request('pad.press', { tag: ctx.tag, button });
    await sleep(settleMs);
  };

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

  // To the top-left corner: a direction that does not move the selection means that edge.
  for (const dir of ['up', 'left'] as const) {
    for (;;) {
      const before = at().focus;
      await press(dir);
      if (matched()) return;
      if (at().focus === before) break;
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
