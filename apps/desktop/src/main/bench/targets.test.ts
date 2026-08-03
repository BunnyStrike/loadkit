import { describe, expect, it, vi } from 'vitest';
import { fetchLiveTargets, loadBenchmarkTargets, findTargetForAppId, __resetTargetsCache, TTL_MS } from './targets';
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
