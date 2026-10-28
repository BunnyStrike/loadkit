// @vitest-environment node
import { expect, it } from 'vitest';
import { compareLatency, latencyStats, probeHandback, type PadPresser } from './measure';

// A fake helper on a fake clock: each press resolves at the time it was asked for,
// so a probe that runs "500 ms" of presses takes no real time.
function fakeHelper(): { h: PadPresser; presses: number[] } {
  const presses: number[] = [];
  const h: PadPresser = {
    request: async <T>(op: string, args?: object) => {
      expect(op).toBe('pad.press');
      expect(args).toMatchObject({ tag: 'pad1', button: 'down' });
      const at = (args as { at: number }).at;
      presses.push(at);
      return { at } as T;
    },
  };
  return { h, presses };
}

const landsOnPress =
  (presses: number[], n: number, delay: number) =>
  async (since: number): Promise<number | null> => {
    const press = presses[n - 1];
    return press !== undefined && press >= since ? press + delay : null;
  };

it('probeHandback: lands on the 4th press, ms is 150 plus the land delay', async () => {
  const { h, presses } = fakeHelper();
  const r = await probeHandback(h, {
    startAt: 1000,
    tag: 'pad1',
    lands: landsOnPress(presses, 4, 12),
    elsewhere: async () => null,
  });
  expect(presses).toEqual([1000, 1050, 1100, 1150]);
  expect(r).toEqual({ ms: 162, pass: true, leaks: [] });
});

it('probeHandback: no landing within 500 ms fails', async () => {
  const { h, presses } = fakeHelper();
  const r = await probeHandback(h, {
    startAt: 0,
    tag: 'pad1',
    lands: async () => null,
    elsewhere: async () => null,
  });
  expect(r).toEqual({ ms: null, pass: false, leaks: [] });
  expect(presses.at(-1)).toBeLessThanOrEqual(5000);
});

it('probeHandback: a landing after the limit reports its ms but fails', async () => {
  const { h, presses } = fakeHelper();
  const r = await probeHandback(h, {
    startAt: 0,
    tag: 'pad1',
    limitMs: 500,
    lands: landsOnPress(presses, 12, 0),
    elsewhere: async () => null,
  });
  expect(r).toEqual({ ms: 550, pass: false, leaks: [] });
});

it('probeHandback: a press seen elsewhere is listed as a leak and fails', async () => {
  const { h, presses } = fakeHelper();
  const sinces: number[] = [];
  const r = await probeHandback(h, {
    startAt: 1000,
    tag: 'pad1',
    lands: landsOnPress(presses, 4, 5),
    elsewhere: async (since) => {
      sinces.push(since);
      return presses.length >= 2 ? 'game window got down' : null;
    },
  });
  expect(r.leaks).toEqual(['game window got down']);
  expect(r.pass).toBe(false);
  expect(presses).toHaveLength(2);
  // Every check looks back to the start, so a slowly reported leak is never missed.
  expect(new Set(sinces)).toEqual(new Set([1000]));
});

it('probeHandback: a leak reported only after the landing press still fails', async () => {
  const { h, presses } = fakeHelper();
  let calls = 0;
  const r = await probeHandback(h, {
    startAt: 0,
    tag: 'pad1',
    lands: landsOnPress(presses, 4, 12),
    // Quiet after each of the four presses; the leak only shows up in the last look.
    elsewhere: async () => (++calls > 4 ? 'late leak' : null),
  });
  expect(presses).toHaveLength(4);
  expect(r).toEqual({ ms: 162, pass: false, leaks: ['late leak'] });
});

it('probeHandback: a leak reported only after the give-up window still fails', async () => {
  const { h, presses } = fakeHelper();
  let calls = 0;
  const r = await probeHandback(h, {
    startAt: 0,
    tag: 'pad1',
    giveUpMs: 100,
    lands: async () => null,
    elsewhere: async () => (++calls > 3 ? 'late leak' : null),
  });
  expect(presses).toEqual([0, 50, 100]);
  expect(r).toEqual({ ms: null, pass: false, leaks: ['late leak'] });
});

it('probeHandback: exactly 500 ms passes, 501 ms fails', async () => {
  for (const [delay, pass] of [[0, true], [1, false]] as const) {
    const { h, presses } = fakeHelper();
    const r = await probeHandback(h, {
      startAt: 0,
      tag: 'pad1',
      lands: landsOnPress(presses, 11, delay),
      elsewhere: async () => null,
    });
    expect(r).toEqual({ ms: 500 + delay, pass, leaks: [] });
  }
});

it('latencyStats: mean, median (even and odd) and nearest-rank p95', () => {
  expect(latencyStats([4, 1, 3, 2])).toEqual({ n: 4, mean: 2.5, median: 2.5, p95: 4 });
  expect(latencyStats([5, 1, 9])).toEqual({ n: 3, mean: 5, median: 5, p95: 9 });
  const twenty = Array.from({ length: 20 }, (_, i) => i + 1);
  expect(latencyStats(twenty).p95).toBe(19);
  expect(() => latencyStats([])).toThrow();
});

it('compareLatency: 8 ms over passes, 9 ms over fails', () => {
  const steam = [10, 20, 30];
  expect(compareLatency([28, 28, 28], steam).pass).toBe(true);
  const over = compareLatency([29, 29, 29], steam);
  expect(over.pass).toBe(false);
  expect(over.loadkit.mean).toBe(29);
  expect(over.steam.mean).toBe(20);
  expect(compareLatency([30, 30, 30], steam, 10).pass).toBe(true);
});
