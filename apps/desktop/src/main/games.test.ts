import { describe, it, expect, beforeEach } from 'vitest';
import { fetchLiveGames, loadGames, __resetGamesCache, parseBundledGameMetadata } from './games';

const game = { id: 'ds', name: 'Dead Space', art: {}, recipes: [] };

describe('fetchLiveGames', () => {
  it('returns the games array on a 200', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ games: [game] }), { status: 200 });
    expect(await fetchLiveGames('https://x/api/v1/games', { fetchImpl: fetchImpl as never }))
      .toEqual([game]);
  });

  it('throws on a non-200', async () => {
    const fetchImpl = async () => new Response('nope', { status: 500 });
    await expect(fetchLiveGames('https://x', { fetchImpl: fetchImpl as never })).rejects.toThrow();
  });

  it('throws when the body has no games array', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ nope: 1 }), { status: 200 });
    await expect(fetchLiveGames('https://x', { fetchImpl: fetchImpl as never })).rejects.toThrow();
  });
});

describe('loadGames', () => {
  beforeEach(() => __resetGamesCache());

  it('falls back to the bundled seed when the live fetch fails', async () => {
    const seed = [{ id: 'seeded', name: 'Seeded', art: {}, recipes: [] }];
    const result = await loadGames({
      fetchImpl: (async () => { throw new Error('offline'); }) as never,
      readSeed: async () => seed,
    });
    expect(result).toEqual(seed);
  });

  it('does NOT cache a seed fallback, so the next call retries live', async () => {
    let calls = 0;
    const deps = {
      fetchImpl: (async () => { calls++; throw new Error('offline'); }) as never,
      readSeed: async () => [],
    };
    await loadGames(deps);
    await loadGames(deps);
    expect(calls).toBe(2);
  });

  it('caches a successful live fetch within the TTL', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ games: [game] }), { status: 200 });
    }) as never;
    await loadGames({ fetchImpl, readSeed: async () => [] });
    await loadGames({ fetchImpl, readSeed: async () => [] });
    expect(calls).toBe(1);
  });
});


it('strict signed seed distinguishes valid empty content from malformed metadata', () => {
  expect(parseBundledGameMetadata([])).toEqual([]);
  expect(parseBundledGameMetadata([game])).toEqual([game]);
  expect(() => parseBundledGameMetadata({ games: [] })).toThrow('malformed');
  expect(() => parseBundledGameMetadata([{ ...game, art: null }])).toThrow('malformed');
  expect(() => parseBundledGameMetadata([{ ...game, steamAppId: 123 }])).toThrow('malformed');
});
