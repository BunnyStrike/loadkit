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
