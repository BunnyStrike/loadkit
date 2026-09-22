import { describe, expect, it, vi } from 'vitest';
import { fetchLiveTargets, loadBenchmarkTargets, findTargetForAppId, toValidatedTarget, __resetTargetsCache, TTL_MS } from './targets';
import type { BenchmarkTarget } from '../../shared/bench-types';

const TARGETS: BenchmarkTarget[] = [
  {
    id: 'a',
    gameSlug: 'game-a',
    steamAppId: '1693980',
    rigbenchRecipeId: 'recipe-a',
    recipeBody: 'body-a',
    appliesTo: ['steamdeck-lcd'],
    requiresSession: 'game',
    buildMismatchPolicy: 'warn',
  },
];
const res = (body: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => body }) as Response;

describe('fetchLiveTargets', () => {
  it('returns targets on a 200 with a valid targets array', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ targets: TARGETS }));
    await expect(fetchLiveTargets('https://x/api/v1/benchmark-targets', { fetchImpl })).resolves.toEqual(TARGETS);
  });
  it('throws on non-200', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({}, false, 503));
    await expect(fetchLiveTargets('https://x', { fetchImpl })).rejects.toThrow();
  });
  it('throws when targets is missing/not an array', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ nope: 1 }));
    await expect(fetchLiveTargets('https://x', { fetchImpl })).rejects.toThrow();
  });
});

describe('loadBenchmarkTargets', () => {
  it('returns targets on a successful fetch', async () => {
    __resetTargetsCache();
    const fetchImpl = vi.fn().mockResolvedValue(res({ targets: TARGETS }));
    await expect(loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 0 })).resolves.toEqual(TARGETS);
  });

  it('returns [] when the fetch throws', async () => {
    __resetTargetsCache();
    const out = await loadBenchmarkTargets({ fetchImpl: () => Promise.reject(new Error('offline')) });
    expect(out).toEqual([]);
  });

  it('does NOT cache a failed fetch — the next call retries live', async () => {
    __resetTargetsCache();
    let calls = 0;
    const fetchImpl = () => {
      calls++;
      return Promise.reject(new Error('offline'));
    };
    await loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 0 });
    await loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 0 });
    expect(calls).toBe(2);
  });

  it('caches a successful fetch within the TTL — two calls inside the window produce exactly one fetch', async () => {
    __resetTargetsCache();
    const fetchImpl = vi.fn().mockResolvedValue(res({ targets: TARGETS }));
    await loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 1000 });
    await loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 1000 + TTL_MS - 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('re-fetches once the TTL has expired — a call past TTL_MS triggers a second fetch', async () => {
    __resetTargetsCache();
    let calls = 0;
    const fetchImpl = () => {
      calls++;
      return Promise.resolve(res({ targets: TARGETS }));
    };
    await loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 1000 });
    await loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 1000 + TTL_MS });
    expect(calls).toBe(2);
  });

  it('rejects a body with no targets array', async () => {
    __resetTargetsCache();
    const fetchImpl = vi.fn().mockResolvedValue(res({ nope: 1 }));
    await expect(loadBenchmarkTargets({ fetchImpl, url: 'https://x', now: () => 0 })).resolves.toEqual([]);
  });
});

describe('toValidatedTarget (final review, Important 4)', () => {
  it('passes a well-formed target through unchanged, optional fields and all', () => {
    const full = { ...TARGETS[0], routeBody: 'route', minRigbenchVersion: '0.4.0', verifiedBuildId: '123', verifiedBuildLabel: 'Aug patch' };
    expect(toValidatedTarget(full)).toEqual(full);
  });

  it.each<[string, unknown]>([
    ['no appliesTo (the exact shape that threw a TypeError out of preflight)', { ...TARGETS[0], appliesTo: undefined }],
    ['appliesTo as a string', { ...TARGETS[0], appliesTo: 'steamdeck-lcd' }],
    ['no gameSlug', { ...TARGETS[0], gameSlug: '' }],
    ['no rigbenchRecipeId', { ...TARGETS[0], rigbenchRecipeId: undefined }],
    ['no recipeBody', { ...TARGETS[0], recipeBody: '' }],
    ['no id', { ...TARGETS[0], id: null }],
    ['an unknown requiresSession', { ...TARGETS[0], requiresSession: 'kiosk' }],
    ['an unknown buildMismatchPolicy', { ...TARGETS[0], buildMismatchPolicy: 'ignore' }],
    ['a bare string', 'nope'],
    ['null', null],
  ])('drops a target with %s', (_label, bad) => {
    expect(toValidatedTarget(bad)).toBeNull();
  });

  it('does NOT default buildMismatchPolicy — refuse and warn mean opposite things about unverified builds', () => {
    expect(toValidatedTarget({ ...TARGETS[0], buildMismatchPolicy: undefined })).toBeNull();
  });

  it('keeps an EMPTY appliesTo — preflight refuses that with a better message than "nothing is published"', () => {
    expect(toValidatedTarget({ ...TARGETS[0], appliesTo: [] })).toMatchObject({ appliesTo: [] });
  });

  it('drops non-string device classes inside appliesTo without failing the whole target', () => {
    expect(toValidatedTarget({ ...TARGETS[0], appliesTo: ['steamdeck-lcd', 7, null] })).toMatchObject({ appliesTo: ['steamdeck-lcd'] });
  });
});

describe('fetchLiveTargets validates every feed element (final review, Important 4)', () => {
  it('drops malformed rows and serves the valid ones — one bad target must not take out every other game', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      res({ targets: [{ ...TARGETS[0], appliesTo: undefined }, TARGETS[0], null, 'garbage'] }),
    );
    await expect(fetchLiveTargets('https://x', { fetchImpl })).resolves.toEqual([TARGETS[0]]);
  });

  it('yields [] rather than a blind-cast array when every row is malformed', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ targets: [{ nope: 1 }, 42] }));
    await expect(fetchLiveTargets('https://x', { fetchImpl })).resolves.toEqual([]);
  });
});

describe('findTargetForAppId', () => {
  it('finds a target by matching steamAppId', () => {
    expect(findTargetForAppId(TARGETS, '1693980')).toEqual(TARGETS[0]);
  });

  it('returns undefined when no target matches the app id', () => {
    expect(findTargetForAppId(TARGETS, 'nope')).toBeUndefined();
  });

  it('returns undefined against a target with no steamAppId', () => {
    const noSteam: BenchmarkTarget[] = [{ ...TARGETS[0], steamAppId: undefined }];
    expect(findTargetForAppId(noSteam, '1693980')).toBeUndefined();
  });
});

describe('loadBenchmarkTargetsStatus', () => {
  // "Nothing published" and "couldn't ask" both look like [] through loadBenchmarkTargets; the
  // results readout must be able to tell them apart.
  it('says whether the feed was actually reached', async () => {
    const { loadBenchmarkTargetsStatus } = await import('./targets');
    __resetTargetsCache();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(loadBenchmarkTargetsStatus({ fetchImpl: () => Promise.reject(new Error('offline')) })).resolves.toEqual({ ok: false });
    warn.mockRestore();
    __resetTargetsCache();
    const fetchImpl = async () => new Response(JSON.stringify({ targets: [] }), { status: 200 });
    await expect(loadBenchmarkTargetsStatus({ fetchImpl, url: 'https://x', now: () => 0 })).resolves.toEqual({ ok: true, targets: [] });
  });
});
