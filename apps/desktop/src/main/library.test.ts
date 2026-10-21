import { describe, expect, it, vi } from 'vitest';
import { createLibraryService } from './library';
import type { LibraryData } from '../shared/types';

const EMPTY: LibraryData = { favorites: [], recent: [] };
const LIB: LibraryData = { favorites: ['netflix'], recent: [{ slug: 'spotify', at: 't' }] };

function stores(initialCache: LibraryData | null = null) {
  let cache = initialCache;
  let queue: import('./library').QueuedWrite[] = [];
  return {
    getToken: () => 'tok',
    readCache: () => cache,
    writeCache: (d: LibraryData) => void (cache = d),
    readQueue: () => queue,
    writeQueue: (q: import('./library').QueuedWrite[]) => void (queue = q),
    peekCache: () => cache,
    peekQueue: () => queue,
  };
}

describe('getLibrary', () => {
  it('fetches with the bearer token, caches, and returns the live library', async () => {
    const s = stores();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify(LIB), { status: 200 }));
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getLibrary()).toEqual(LIB);
    expect(s.peekCache()).toEqual(LIB);
    expect(fetchImpl).toHaveBeenCalledWith('https://x/api/me/library', expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer tok' }),
    }));
  });

  it('falls back to the cache when the fetch fails (offline)', async () => {
    const s = stores(LIB);
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getLibrary()).toEqual(LIB);
  });

  it('returns empty when offline with no cache (never throws)', async () => {
    const s = stores(null);
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getLibrary()).toEqual(EMPTY);
  });

  it('returns empty (no fetch) when signed out', async () => {
    const s = { ...stores(), getToken: () => null };
    const fetchImpl = vi.fn();
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    expect(await svc.getLibrary()).toEqual(EMPTY);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('toggleFavorite', () => {
  it('POSTs the favorite and does not queue on success', async () => {
    const s = stores();
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    await svc.toggleFavorite('netflix', true);
    expect(fetchImpl).toHaveBeenCalledWith('https://x/api/me/favorites', expect.objectContaining({ method: 'POST' }));
    expect(s.peekQueue()).toEqual([]);
  });

  it('queues the write when the POST fails', async () => {
    const s = stores();
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    await svc.toggleFavorite('netflix', true);
    expect(s.peekQueue()).toEqual([{ kind: 'favorite', slug: 'netflix', on: true }]);
  });
});

describe('recordLaunch', () => {
  it('queues on failure and flushQueue drains it when back online', async () => {
    const s = stores();
    let online = false;
    const fetchImpl = vi.fn().mockImplementation(async () => {
      if (!online) throw new Error('offline');
      return new Response('{}', { status: 200 });
    });
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    await svc.recordLaunch('netflix');
    expect(s.peekQueue()).toEqual([{ kind: 'launch', slug: 'netflix' }]);
    online = true;
    await svc.flushQueue();
    expect(s.peekQueue()).toEqual([]);
  });
});

describe('pinned games', () => {
  const mk = (s: ReturnType<typeof stores>, fetchImpl: unknown) =>
    createLibraryService({ ...s, fetchImpl: fetchImpl as typeof fetch, base: 'https://x' });

  it('POSTs {gameKey,on} to /api/me/pinned-games, updates the cache optimistically, no queue on 204', async () => {
    const s = stores(LIB);
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await mk(s, fetchImpl).togglePinnedGame('steam:620', true);
    expect(fetchImpl).toHaveBeenCalledWith('https://x/api/me/pinned-games', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ gameKey: 'steam:620', on: true }),
    }));
    expect(s.peekCache()?.pinnedGames?.map(p => p.gameKey)).toEqual(['steam:620']);
    expect(s.peekQueue()).toEqual([]);
  });

  it('queues a failed pin and flushQueue replays it', async () => {
    const s = stores();
    let online = false;
    const fetchImpl = vi.fn().mockImplementation(async () => {
      if (!online) throw new Error('offline');
      return new Response(null, { status: 204 });
    });
    const svc = mk(s, fetchImpl);
    await svc.togglePinnedGame('steam:620', true);
    expect(s.peekQueue()).toEqual([{ kind: 'pin', gameKey: 'steam:620', on: true }]);
    online = true;
    await svc.flushQueue();
    expect(s.peekQueue()).toEqual([]);
    expect(fetchImpl).toHaveBeenLastCalledWith('https://x/api/me/pinned-games', expect.objectContaining({
      body: JSON.stringify({ gameKey: 'steam:620', on: true }),
    }));
  });

  it.each([409, 400])('a %i is dropped from the queue (not retried) and the optimistic pin is undone', async (status) => {
    const s = stores();
    s.writeQueue([{ kind: 'pin', gameKey: 'steam:620', on: true }]);
    s.writeCache({ ...EMPTY, pinnedGames: [{ gameKey: 'steam:620', pinnedAt: 't' }] });
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status }));
    await mk(s, fetchImpl).flushQueue();
    expect(s.peekQueue()).toEqual([]);
    expect(s.peekCache()?.pinnedGames).toEqual([]);
  });

  it('a 500 stays queued', async () => {
    const s = stores();
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 500 }));
    await mk(s, fetchImpl).togglePinnedGame('steam:620', true);
    expect(s.peekQueue()).toHaveLength(1);
  });

  it('getLibrary parses pinnedGames and tolerates an old API without it', async () => {
    const pins = [{ gameKey: 'steam:1', pinnedAt: 't' }];
    const withPins = mk(stores(), vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...LIB, pinnedGames: pins }), { status: 200 })));
    expect((await withPins.getLibrary()).pinnedGames).toEqual(pins);
    const old = mk(stores(), vi.fn().mockResolvedValue(new Response(JSON.stringify(LIB), { status: 200 })));
    expect((await old.getLibrary()).pinnedGames).toBeUndefined();
  });

  it('getLibrary keeps a still-queued pin over a stale server answer', async () => {
    const s = stores();
    s.writeQueue([{ kind: 'pin', gameKey: 'steam:9', on: true }]);
    const svc = mk(s, vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...LIB, pinnedGames: [] }), { status: 200 })));
    expect((await svc.getLibrary()).pinnedGames?.map(p => p.gameKey)).toEqual(['steam:9']);
  });
});
