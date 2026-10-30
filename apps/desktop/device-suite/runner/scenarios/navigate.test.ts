// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { TestChannelEvent } from '../../../src/shared/test-channel';
import { CannotReachError, lastNav, NAV_REPORT_MS, navigateTo, NoReportError } from './navigate';

// A pad that moves a selection around a small grid and reports it like Loadkit's nav events.
// Every press is reported like Loadkit does: an acted press, then where it went NAV_REPORT_MS later. `late`: as on the device,
// the report at the press names the selection it started from, and where it went is relayed `late` real ms later; `lost` drops it.
function grid(rows: string[][], opts: { start: [number, number]; route?: string; labels?: Record<string, string>; backTo?: string; late?: number; lost?: boolean }) {
  const log: TestChannelEvent[] = [];
  let [r, c] = opts.start;
  let route = opts.route ?? 'games';
  let at = 0;
  const nav = (when: number): TestChannelEvent => {
    const focus = rows[r]?.[c] ?? null;
    const label = focus === null ? undefined : opts.labels?.[focus];
    return { t: 'nav', at: when, route, focus, ring: true, ...(label ? { label } : {}) };
  };
  log.push(nav(++at));
  const presses: string[] = [];
  const move = (button: string) => {
    if (button === 'up' && r > 0) r--;
    if (button === 'down' && rows[r + 1]) r++;
    if (button === 'left' && c > 0) c--;
    if (button === 'right' && c < rows[r]!.length - 1) c++;
    c = Math.min(c, rows[r]!.length - 1);
    if (button === 'rb') route = route === 'library' ? 'games' : route === 'games' ? 'library' : route;
    if (button === 'b' && opts.backTo !== undefined) route = opts.backTo;
  };
  const ctx = {
    tag: 'suite',
    h: {
      channelLog: () => [...log],
      request: async (_op: string, args: { button: string }) => {
        presses.push(args.button);
        const downAt = (at += 10);
        log.push({ t: 'press', at: downAt + 1, path: 'evdev', intent: args.button as never, fate: 'acted' }, nav(downAt + 2));
        move(args.button);
        const settled = nav((at = downAt + 1 + NAV_REPORT_MS));
        if (opts.late === undefined) log.push(settled);
        else if (!opts.lost) setTimeout(() => log.push(settled), opts.late);
        return { at: downAt };
      },
    },
  } as unknown as Parameters<typeof navigateTo>[0];
  return { ctx, presses, log };
}
const ROWS = [['bar-a', 'bar-b'], ['tile-1', 'tile-2', 'tile-3'], ['tile-4']];

describe('navigateTo', () => {
  it('does nothing when the target is already focused', async () => {
    const { ctx, presses } = grid(ROWS, { start: [1, 1] });
    await navigateTo(ctx, { route: 'games', focusMatches: /^tile-2$/ }, 40, { settleMs: 0 });
    expect(presses).toEqual([]);
  });

  it('walks the whole layout from wherever it starts', async () => {
    for (const target of ['tile-1', 'tile-3', 'tile-4', 'bar-b']) {
      const { ctx } = grid(ROWS, { start: [1, 2] });
      await navigateTo(ctx, { focusMatches: new RegExp(`^${target}$`) }, 40, { settleMs: 0 });
      expect(lastNav(ctx.h.channelLog())?.focus).toBe(target);
    }
  });

  it('takes a report that came a little early as the settled one (Loadkit stamps on receipt, so the gap is not exactly 350 ms)', async () => {
    const { ctx, log } = grid(ROWS, { start: [1, 0] });
    log.push({ t: 'press', at: 1000, path: 'evdev', intent: 'right', fate: 'acted' }, { t: 'nav', at: 1000 + NAV_REPORT_MS - 25, route: 'games', focus: 'tile-2', ring: true });
    await navigateTo(ctx, { route: 'games', focusMatches: /^tile-2$/ }, 40, { settleMs: 0, reportWaitMs: 50, after: 1000 });
  });

  it('waits for the report of where an acted press went, even when it is relayed late', async () => {
    const prompt = grid(ROWS, { start: [1, 0] });
    await navigateTo(prompt.ctx, { route: 'games', focusMatches: /^tile-3$/ }, 40, { settleMs: 0 });
    const { ctx, presses } = grid(ROWS, { start: [1, 0], late: 30 });
    await navigateTo(ctx, { route: 'games', focusMatches: /^tile-3$/ }, 40, { settleMs: 0 });
    expect(presses).toEqual(prompt.presses);
    const row = grid(ROWS, { start: [1, 0], late: 30 });
    await navigateTo(row.ctx, { route: 'games', focusMatches: /^tile-3$/, row: ['tile-1', 'tile-2', 'tile-3'] }, 40, { settleMs: 0 });
    expect(row.presses).toEqual(['right', 'right']);
  });

  it('starts from where the press before the walk went once its late report comes, not from the stale one', async () => {
    const { ctx, presses, log } = grid(ROWS, { start: [1, 2] });
    log.push({ t: 'press', at: 100, path: 'evdev', intent: 'confirm', fate: 'acted' }, { t: 'nav', at: 101, route: 'games', focus: 'tile-1', ring: false });
    setTimeout(() => log.push({ t: 'nav', at: 100 + NAV_REPORT_MS, route: 'games', focus: 'tile-3', ring: true }), 30);
    await navigateTo(ctx, { route: 'games', focusMatches: /^tile-3$/ }, 40, { settleMs: 0, after: 99 });
    expect(presses).toEqual([]);
  });

  it('with no A before it, a walk whose last press was never reported does not return the stale match', async () => {
    // The last press (at 100) was acted on, and the only report after it is the one at the press, naming tile-2 where it started.
    const { ctx, presses, log } = grid(ROWS, { start: [1, 2] });
    log.push({ t: 'hello', at: 50, pid: 1, version: '0' }, { t: 'press', at: 100, path: 'evdev', intent: 'right', fate: 'acted' }, { t: 'nav', at: 101, route: 'games', focus: 'tile-2', ring: true });
    const err = await navigateTo(ctx, { route: 'games', focusMatches: /^tile-2$/ }, 40, { settleMs: 0, reportWaitMs: 50 }).catch((e) => e);
    expect(err).toBeInstanceOf(NoReportError);
    expect(presses).toEqual([]);
  });

  it('a press made before Loadkit last started (its hello) never holds a walk up', async () => {
    const { ctx, presses, log } = grid(ROWS, { start: [1, 0] });
    log.unshift({ t: 'press', at: 0, path: 'evdev', intent: 'right', fate: 'acted' });
    log.push({ t: 'hello', at: 2, pid: 2, version: '0' }, { t: 'nav', at: 3, route: 'games', focus: 'tile-1', ring: true });
    await navigateTo(ctx, { route: 'games', focusMatches: /^tile-1$/ }, 40, { settleMs: 0, reportWaitMs: 50 });
    expect(presses).toEqual([]);
  });

  it('stops with no settled report, after one press, when the report of where it went never comes', async () => {
    const { ctx, presses } = grid(ROWS, { start: [1, 0], late: 0, lost: true });
    const started = Date.now();
    const err = await navigateTo(ctx, { route: 'games', focusMatches: /^tile-3$/ }, 40, { settleMs: 0, reportWaitMs: 50 }).catch((e) => e);
    expect(err).toBeInstanceOf(NoReportError);
    expect(err).not.toBeInstanceOf(CannotReachError);
    expect(presses).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('never takes an earlier press\'s report for this one\'s: a stale match one step short is not returned', async () => {
    // tile-2 is the target. The walk starts on tile-1 with the report of an earlier press (at 5) only now naming tile-2
    // as it was: that nav predates the walk, and after `after` (the A just pressed at 10) nothing is reported, so no match.
    const { ctx, presses, log } = grid(ROWS, { start: [1, 0] });
    log.push({ t: 'press', at: 5, path: 'evdev', intent: 'right', fate: 'acted' }, { t: 'nav', at: 5 + NAV_REPORT_MS, route: 'games', focus: 'tile-2', ring: true });
    const err = await navigateTo(ctx, { route: 'games', focusMatches: /^tile-2$/ }, 40, { settleMs: 0, reportWaitMs: 50, after: 5 + NAV_REPORT_MS + 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(NoReportError);
    expect(presses).toEqual([]);
  });

  it('switches tabs with the bumper until the route matches', async () => {
    const { ctx, presses } = grid(ROWS, { start: [1, 0], route: 'library' });
    await navigateTo(ctx, { route: 'games', focusMatches: /^tile-1$/ }, 40, { settleMs: 0 });
    expect(presses).toEqual(['rb']);
  });

  it('backs out of a page that is not a tab (a game\'s details) before using the bumper', async () => {
    const { ctx, presses } = grid(ROWS, { start: [1, 0], route: 'game-details', backTo: 'games' });
    await navigateTo(ctx, { route: 'games', focusMatches: /^tile-1$/ }, 40, { settleMs: 0 });
    expect(presses).toEqual(['b']);
  });

  it('says where it stuck when backing out does not reach a tab', async () => {
    const { ctx, presses } = grid(ROWS, { start: [1, 0], route: 'game-details' });
    await expect(navigateTo(ctx, { route: 'games', focusMatches: /^tile-1$/ }, 40, { settleMs: 0 })).rejects.toThrow(/route stayed game-details/);
    expect(presses.filter((b) => b === 'b')).toHaveLength(3);
    expect(presses).not.toContain('rb');
  });

  it('throws cannot reach <target> when nothing matches', async () => {
    const { ctx } = grid(ROWS, { start: [0, 0] });
    const target = { route: 'games', focusMatches: /^nope$/ };
    await expect(navigateTo(ctx, target, 40, { settleMs: 0 })).rejects.toThrow('cannot reach games:/^nope$/');
    await expect(navigateTo(ctx, target, 40, { settleMs: 0 })).rejects.toBeInstanceOf(CannotReachError);
  });

  it('finds a tile by its label when its key says nothing, and still by its key', async () => {
    const rows = [['bar'], ['sn:focusable-item-3', 'sn:focusable-item-4', 'sn:focusable-item-5']];
    const labels = { 'sn:focusable-item-3': 'SteamHalf-Life Installed', 'sn:focusable-item-4': 'ModThey Hunger', 'sn:focusable-item-5': 'ManualLoadkit probe game' };
    const a = grid(rows, { start: [0, 0], labels });
    await navigateTo(a.ctx, { route: 'games', focusMatches: /^.{0,12}Loadkit probe game/ }, 40, { settleMs: 0 });
    expect(lastNav(a.ctx.h.channelLog())?.focus).toBe('sn:focusable-item-5');
    const b = grid(rows, { start: [0, 0], labels });
    await navigateTo(b.ctx, { focusMatches: /^sn:focusable-item-4$/ }, 40, { settleMs: 0 });
    expect(lastNav(b.ctx.h.channelLog())?.label).toBe('ModThey Hunger');
  });

  it('a failed walk says which route it ended on', async () => {
    const { ctx } = grid(ROWS, { start: [0, 0], route: 'games' });
    const err = await navigateTo(ctx, { route: 'games', focusMatches: /^nope$/ }, 40, { settleMs: 0 }).catch((e) => e);
    expect(err).toBeInstanceOf(CannotReachError);
    expect((err as CannotReachError).route).toBe('games');
    const wrong = await navigateTo(ctx, { route: 'game-details', focusMatches: /^x$/ }, 40, { settleMs: 0 }).catch((e) => e);
    expect((wrong as CannotReachError).route).toBe('games');
  });

  it('steps through an open dropdown from the selected option straight to the target, never past it', async () => {
    const OPTS = [['opt-all'], ['opt-steam'], ['opt-manual']];
    const list = OPTS.map(([k]) => k!);
    const below = grid(OPTS, { start: [0, 0] });
    await navigateTo(below.ctx, { focusMatches: /^opt-manual$/, list }, 40, { settleMs: 0 });
    expect(below.presses).toEqual(['down', 'down']);
    const above = grid(OPTS, { start: [2, 0] });
    await navigateTo(above.ctx, { focusMatches: /^opt-all$/, list }, 40, { settleMs: 0 });
    expect(above.presses).toEqual(['up', 'up']);
    const missing = grid(OPTS, { start: [1, 0] });
    await expect(navigateTo(missing.ctx, { focusMatches: /^opt-gog$/, list }, 40, { settleMs: 0 })).rejects.toThrow(/not in the list/);
    expect(missing.presses).toEqual([]);
    const closed = grid(ROWS, { start: [1, 0] });
    await expect(navigateTo(closed.ctx, { focusMatches: /^opt-all$/, list }, 40, { settleMs: 0 })).rejects.toThrow(/the list is not open/);
    expect(closed.presses).toEqual([]);
  });

  // A top bar, a long toolbar, and a grid of tiles with Norigin's automatic keys, as on the Games page.
  const PAGE = [['top-home', 'top-games'], ['b-1', 'b-2', 'b-3', 'b-4', 'b-5', 'b-6'], ['sn:focusable-item-1', 'sn:focusable-item-2'], ['sn:focusable-item-3']];
  const BAR = PAGE[1]!;

  it('a tile step goes down into the grid and scans only the grid, never back up through the toolbar', async () => {
    const { ctx, presses } = grid(PAGE, { start: [1, 4] });
    await navigateTo(ctx, { route: 'games', focusMatches: /^sn:focusable-item-3$/, tile: true }, 40, { settleMs: 0 });
    expect(presses).not.toContain('up');
    expect(presses).toEqual(['down', 'left', 'left', 'right', 'right', 'down']);
  });

  it('a tile step with no tiles below says so', async () => {
    const { ctx } = grid(PAGE.slice(0, 2), { start: [1, 0] });
    await expect(navigateTo(ctx, { route: 'games', focusMatches: /^sn:focusable-item-3$/, tile: true }, 40, { settleMs: 0 })).rejects.toThrow(/no tiles shown/);
  });

  it('a toolbar step goes up or down into the row, then steps along it by its order', async () => {
    const fromGrid = grid(PAGE, { start: [2, 1] });
    await navigateTo(fromGrid.ctx, { route: 'games', focusMatches: /^b-1$/, row: BAR }, 40, { settleMs: 0 });
    expect(fromGrid.presses).toEqual(['up', 'left']);
    const fromTop = grid(PAGE, { start: [0, 0] });
    await navigateTo(fromTop.ctx, { route: 'games', focusMatches: /^b-3$/, row: BAR }, 40, { settleMs: 0 });
    expect(fromTop.presses).toEqual(['up', 'down', 'right', 'right']);
    const missing = grid(PAGE, { start: [1, 0] });
    await expect(navigateTo(missing.ctx, { focusMatches: /^b-9$/, row: BAR }, 40, { settleMs: 0 })).rejects.toThrow(/not in the row/);
    expect(missing.presses).toEqual([]);
  });

  it('a toolbar step passes a lone button between the grid and the row on its way up', async () => {
    const withSort = [PAGE[0]!, BAR, ['sort'], ...PAGE.slice(2)];
    const { ctx, presses } = grid(withSort, { start: [3, 1] });
    await navigateTo(ctx, { route: 'games', focusMatches: /^b-1$/, row: BAR }, 40, { settleMs: 0 });
    expect(presses).toEqual(['up', 'up']);
  });

  it('gives up at maxPresses', async () => {
    const { ctx, presses } = grid(ROWS, { start: [0, 0] });
    await expect(navigateTo(ctx, { focusMatches: /^tile-4$/ }, 3, { settleMs: 0 })).rejects.toThrow(/gave up after 3 presses/);
    expect(presses).toHaveLength(3);
  });

  it('does not press a d-pad to change a non-tab route', async () => {
    const { ctx, presses } = grid(ROWS, { start: [0, 0], route: 'games' });
    await expect(navigateTo(ctx, { route: 'game-details', focusMatches: /^bar-a$/ }, 40, { settleMs: 0 })).rejects.toThrow(/cannot reach/);
    expect(presses).toEqual([]);
  });
});
