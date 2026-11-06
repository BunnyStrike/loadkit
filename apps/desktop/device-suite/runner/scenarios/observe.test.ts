// @vitest-environment node
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TestChannelEvent } from '../../../src/shared/test-channel';
import type { RunContext } from '../context';
import { actedSince, evidenceFor, isRealPadPress, navChangesSince, toLoadkit, toProbeGame, whose, type Timing } from './observe';

const T: Timing = { settleMs: 0, landWaitMs: 0, pollMs: 1, quietMs: 0, connectMs: 10, focusMs: 10, steamSettleMs: 250, takesPressMs: 0, menuTakesPadMs: 0 };
const REAL = '/dev/input/event12';
const press = (at: number, node?: string, fate: 'acted' | 'held' = 'acted'): TestChannelEvent =>
  ({ t: 'press', at, path: 'evdev', intent: 'down', fate, ...(node ? { node } : {}) });

function ctxWith(
  log: TestChannelEvent[],
  extra: { probe?: { at: number; button: string; instance: number }[]; urls?: string[]; focusPid?: number; focusAt?: (t: number) => number } = {},
): RunContext {
  return {
    realPads: [{ node: REAL, name: 'DualSense', uniq: 'aa:bb' }],
    h: {
      channelLog: () => log,
      request: async (op: string, args?: object) => {
        if (op === 'probe.log') return { lines: extra.probe ?? [] };
        if (op === 'steamlog.since') return { lines: [], urls: extra.urls ?? [], appErrors: [] };
        if (op === 'focus.read') return { window: '1', app: '1', pid: extra.focusPid ?? 500 };
        // Who had focus at a time: Loadkit (500) unless a test says otherwise.
        if (op === 'focus.at') return { window: 1, app: 1, pid: extra.focusAt ? extra.focusAt((args as { at: number }).at) : 500, live: false };
        throw new Error(op);
      },
    },
  } as unknown as RunContext;
}

describe('observation', () => {
  it('a press from a real pad is not the suite\'s, alone or with the fake pad', () => {
    const real = REAL;
    expect(isRealPadPress(press(1, real) as never, ctxWith([]).realPads)).toBe(true);
    expect(isRealPadPress(press(1, `${real},/dev/input/event99`) as never, ctxWith([]).realPads)).toBe(false);
    expect(isRealPadPress(press(1) as never, ctxWith([]).realPads)).toBe(false);
  });

  it('whose: a press with no node or a suite node is the suite\'s, real pads only is real, anything else is unexpected', () => {
    const { realPads } = ctxWith([]);
    const suite = ['/dev/input/event99', '/dev/input/event150'];
    const w = (node?: string) => whose(press(1, node) as never, suite, realPads);
    expect(w()).toBe('suite');
    expect(w('/dev/input/event99')).toBe('suite');
    expect(w('/dev/input/event150')).toBe('suite');
    expect(w(`${REAL},/dev/input/event99`)).toBe('suite');
    expect(w(REAL)).toBe('real');
    expect(w('/dev/input/event77')).toBe('other');
    expect(w(`/dev/input/event77,${REAL}`)).toBe('other');
  });

  it('actedSince counts the fake pad\'s acted presses only, from the start of the window', () => {
    const log = [press(5, '/dev/input/event99'), press(10, REAL), press(11, '/dev/input/event99', 'held'), press(12, '/dev/input/event99')];
    const ctx = ctxWith(log);
    expect(actedSince(ctx, 0).map((p) => p.at)).toEqual([5, 12]);
    expect(actedSince(ctx, 6).map((p) => p.at)).toEqual([12]);
    expect(actedSince(ctx, 0, 12).map((p) => p.at)).toEqual([5]);
  });

  it('navChangesSince ignores re-reports of the same selection', () => {
    const nav = (at: number, focus: string): TestChannelEvent => ({ t: 'nav', at, route: 'games', focus, ring: true });
    const ctx = ctxWith([nav(1, 'a'), nav(10, 'a'), nav(11, 'b')]);
    expect(navChangesSince(ctx, 5).map((n) => n.focus)).toEqual(['b']);
  });

  it('toLoadkit: lands on an acted press, ignores a real pad\'s, and reports a probe line, a URL and a foreign focus as elsewhere', async () => {
    const quiet = toLoadkit(ctxWith([press(20, REAL)]), T, { pid: 500, mark: { mark: 0 } });
    expect(await quiet.lands(0)).toBeNull();
    expect(await quiet.elsewhere(0)).toBeNull();

    const live = toLoadkit(ctxWith([press(20, '/dev/input/event99')]), T, { pid: 500, mark: { mark: 0 } });
    expect(await live.lands(0)).toBe(20);
    expect(await live.lands(21)).toBeNull();

    const probe = toLoadkit(ctxWith([], { probe: [{ at: 8, button: 'dpad_down', instance: 1 }] }), T, { pid: 500, mark: { mark: 0 } });
    expect(await probe.elsewhere(5)).toMatch(/probe game logged dpad_down/);
    expect(await probe.elsewhere(9)).toBeNull();

    const url = toLoadkit(ctxWith([], { urls: ['steam://rungameid/70'] }), T, { pid: 500, mark: { mark: 0 } });
    expect(await url.elsewhere(0)).toMatch(/new ExecuteSteamURL steam:\/\/rungameid\/70/);
    const own = toLoadkit(ctxWith([], { urls: ['steam://rungameid/13825715762712543232'] }), T, { pid: 500, mark: { mark: 0 }, ignoreUrls: /13825715762712543232/ });
    expect(await own.elsewhere(0)).toBeNull();

    // Loadkit pinning Steam Input to itself is no leak; a pin to any other app (a game's config taken over) still is.
    const pin = toLoadkit(ctxWith([], { urls: ['steam://forceinputappid/3219050300'] }), T, { pid: 500, mark: { mark: 0 } });
    expect(await pin.elsewhere(0)).toBeNull();
    const other = toLoadkit(ctxWith([], { urls: ['steam://forceinputappid/3219050300', 'steam://forceinputappid/70'] }), T, { pid: 500, mark: { mark: 0 }, ignoreUrls: /13825715762712543232/ });
    expect(await other.elsewhere(0)).toMatch(/new ExecuteSteamURL steam:\/\/forceinputappid\/70$/);
    const longer = toLoadkit(ctxWith([], { urls: ['steam://forceinputappid/32190503001'] }), T, { pid: 500, mark: { mark: 0 } });
    expect(await longer.elsewhere(0)).toMatch(/forceinputappid\/32190503001/);
  });

  it('toLoadkit: a focus that is not Loadkit\'s is a leak only after it has lasted the whole limit', async () => {
    const pids = [900, 900, 500, 900, 900, 900, 900];
    const ctx = ctxWith([]);
    (ctx.h as { request: unknown }).request = async (op: string) => {
      if (op === 'probe.log') return { lines: [] };
      if (op === 'steamlog.since') return { lines: [], urls: [], appErrors: [] };
      return { window: '1', app: '1', pid: pids.shift() ?? 900 };
    };
    const o = toLoadkit(ctx, T, { pid: 500, mark: { mark: 0 }, foreignLooks: 3 });
    // 900, 900 (a transient), then Loadkit (resets), then 900 x3: only the third in a row counts.
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push(await o.elsewhere(0));
    expect(seen.slice(0, 5)).toEqual([null, null, null, null, null]);
    expect(seen[5]).toMatch(/focus is .*pid 900, not Loadkit.* for 3 looks in a row/);
    expect(o.notes.length).toBeGreaterThan(0);
  });

  it('toLoadkit: an acted press only lands when Loadkit had the focus at that time (Steam\'s UI in front is a dead pad, not a landing)', async () => {
    const log = [press(20, '/dev/input/event99'), press(120, '/dev/input/event99')];
    // Steam's UI (pid 900) has focus until 100, then Loadkit (500).
    const focusAt = (t: number) => (t < 100 ? 900 : 500);
    const o = toLoadkit(ctxWith(log, { focusAt }), T, { pid: 500, mark: { mark: 0 } });
    expect(await o.lands(0)).toBe(120);
    const never = toLoadkit(ctxWith(log, { focusAt: () => 900 }), T, { pid: 500, mark: { mark: 0 } });
    expect(await never.lands(0)).toBeNull();
    // A moment of lag between the press and the focus read is allowed for: focus changed 5 ms after the press's stamp.
    const lag = toLoadkit(ctxWith([press(20, '/dev/input/event99')], { focusAt: (t) => (t < 25 ? 900 : 500) }), T, { pid: 500, mark: { mark: 0 } });
    expect(await lag.lands(0)).toBe(20);
  });

  it('toLoadkit: lands waits for a press to take effect before answering null', async () => {
    const log: TestChannelEvent[] = [];
    setTimeout(() => log.push(press(77, '/dev/input/event99')), 30);
    const patient = toLoadkit(ctxWith(log), { ...T, landWaitMs: 300 }, { pid: 500, mark: { mark: 0 } });
    expect(await patient.lands(0)).toBe(77);
    const log2: TestChannelEvent[] = [];
    setTimeout(() => log2.push(press(77, '/dev/input/event99')), 30);
    const impatient = toLoadkit(ctxWith(log2), { ...T, landWaitMs: 0 }, { pid: 500, mark: { mark: 0 } });
    expect(await impatient.lands(0)).toBeNull();
  });

  it('the answers are cumulative: asking again with the same window gives the same answer', async () => {
    const o = toLoadkit(ctxWith([press(20, '/dev/input/event99')], { probe: [{ at: 8, button: 'x', instance: 1 }] }), T, { pid: 500, mark: { mark: 0 } });
    expect([await o.lands(0), await o.lands(0)]).toEqual([20, 20]);
    expect([await o.elsewhere(0), await o.elsewhere(0)]).toEqual([await o.elsewhere(0), await o.elsewhere(0)]);
  });

  it('toProbeGame: lands on a probe line since the start, elsewhere on an acted Loadkit press', async () => {
    const o = toProbeGame(ctxWith([press(30, '/dev/input/event99')], { probe: [{ at: 25, button: 'dpad_down', instance: 1 }] }), T, { mark: { mark: 0 } });
    expect(await o.lands(20)).toBe(25);
    expect(await o.lands(26)).toBeNull();
    expect(await o.elsewhere(20)).toMatch(/Loadkit acted on down at 30/);
  });
});

describe('evidenceFor', () => {
  function evidenceCtx(events: TestChannelEvent[]) {
    const artifactsDir = mkdtempSync(join(tmpdir(), 'suite-evidence-'));
    const ctx = {
      artifactsDir,
      h: {
        channelLog: () => events,
        request: async (op: string) => {
          if (op === 'focus.read') return { window: 1, app: 2, pid: 3 };
          throw new Error(`${op} not faked`);
        },
      },
      ssh: { exec: async () => ({ code: 1, stdout: '', stderr: 'no device' }) },
    } as unknown as RunContext;
    return { ctx, artifactsDir };
  }
  const nav = (at: number): TestChannelEvent => ({ t: 'nav', at, route: 'games', focus: `sn:focusable-item-${at}`, ring: true });

  it('a trail longer than the evidence keeps the last events inline and writes the whole trail beside the screenshot', async () => {
    const { ctx, artifactsDir } = evidenceCtx(Array.from({ length: 150 }, (_, i) => nav(1000 + i)));
    const out = await evidenceFor(ctx, 'handoff.game.probe', { since: 0 });
    const path = join(artifactsDir, 'handoff.game.probe.trail.txt');
    expect(out[0]).toBe(`channel: 90 earlier events left out; the whole trail: ${path}`);
    expect(out.filter((l) => l.startsWith('channel ')).length).toBe(60);
    const trail = readFileSync(path, 'utf8').trim().split('\n');
    expect(trail).toHaveLength(150);
    expect(trail[0]).toContain('sn:focusable-item-1000');
  });

  it('a short trail stays inline and writes no file', async () => {
    const { ctx } = evidenceCtx([nav(1), nav(2)]);
    const out = await evidenceFor(ctx, 'x', { since: 0 });
    expect(out.filter((l) => l.startsWith('channel ')).length).toBe(2);
    expect(out.some((l) => l.includes('whole trail'))).toBe(false);
  });
});
