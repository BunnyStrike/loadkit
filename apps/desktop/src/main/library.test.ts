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
    getOwner: async () => 'u1',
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

  it('rejects with pin-unavailable, caching and queuing nothing, when the owner cannot be resolved', async () => {
    const s = stores(LIB);
    const fetchImpl = vi.fn();
    const svc = createLibraryService({ ...s, getOwner: async () => null, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    await expect(svc.togglePinnedGame('steam:620', true)).rejects.toMatchObject({ code: 'pin-unavailable' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(s.peekQueue()).toEqual([]);
    expect(s.peekCache()?.pinnedGames).toBeUndefined();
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
    expect(s.peekQueue()).toEqual([{ kind: 'pin', gameKey: 'steam:620', on: true, owner: 'u1' }]);
    online = true;
    await svc.flushQueue();
    expect(s.peekQueue()).toEqual([]);
    expect(fetchImpl).toHaveBeenLastCalledWith('https://x/api/me/pinned-games', expect.objectContaining({
      body: JSON.stringify({ gameKey: 'steam:620', on: true }),
    }));
  });

  it.each([409, 400])('a %i is dropped from the queue (not retried) and the optimistic pin is undone', async (status) => {
    const s = stores();
    s.writeQueue([{ kind: 'pin', gameKey: 'steam:620', on: true, owner: 'u1' }]);
    s.writeCache({ ...EMPTY, pinOwner: 'u1', pinnedGames: [{ gameKey: 'steam:620', pinnedAt: 't' }] });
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
    s.writeQueue([{ kind: 'pin', gameKey: 'steam:9', on: true, owner: 'u1' }]);
    const svc = mk(s, vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...LIB, pinnedGames: [] }), { status: 200 })));
    expect((await svc.getLibrary()).pinnedGames?.map(p => p.gameKey)).toEqual(['steam:9']);
  });
});

describe('pinned games: accounts and retries', () => {
  const mk = (s: ReturnType<typeof stores>, fetchImpl: unknown, extra = {}) =>
    createLibraryService({ ...s, fetchImpl: fetchImpl as typeof fetch, base: 'https://x', ...extra });

  it('retries the queue in-session after a successful getLibrary', async () => {
    const s = stores();
    s.writeQueue([{ kind: 'pin', gameKey: 'steam:7', on: true, owner: 'u1' }]);
    const fetchImpl = vi.fn().mockImplementation(async (url: string) =>
      url.endsWith('/library') ? new Response(JSON.stringify(LIB), { status: 200 }) : new Response(null, { status: 204 }));
    await mk(s, fetchImpl).getLibrary();
    await vi.waitFor(() => expect(s.peekQueue()).toEqual([]));
    expect(fetchImpl).toHaveBeenCalledWith('https://x/api/me/pinned-games', expect.anything());
  });

  it('a refused pin is out of the queue and the cache BEFORE the change is signalled', async () => {
    const s = stores();
    s.writeQueue([{ kind: 'pin', gameKey: 'steam:7', on: true, owner: 'u1' }]);
    s.writeCache({ ...EMPTY, pinOwner: 'u1', pinnedGames: [{ gameKey: 'steam:7', pinnedAt: 't' }] });
    const seen: { queue: unknown[]; pins: unknown } [] = [];
    const onPinsChanged = vi.fn(() => seen.push({ queue: s.peekQueue(), pins: s.peekCache()?.pinnedGames }));
    await mk(s, vi.fn().mockResolvedValue(new Response('{}', { status: 409 })), { onPinsChanged }).flushQueue();
    expect(seen).toEqual([{ queue: [], pins: [] }]);
  });

  it('keeps writes enqueued while a flush is in flight', async () => {
    const s = stores();
    s.writeQueue([{ kind: 'favorite', slug: 'a', on: true }]);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const fetchImpl = vi.fn().mockImplementation(async () => { await gate; return new Response('{}', { status: 500 }); });
    const svc = mk(s, fetchImpl);
    const flushing = svc.flushQueue();
    s.writeQueue([...s.peekQueue(), { kind: 'launch', slug: 'b' }]);
    release();
    await flushing;
    expect(s.peekQueue()).toEqual([{ kind: 'favorite', slug: 'a', on: true }, { kind: 'launch', slug: 'b' }]);
  });
});

describe('pinned games: ownership', () => {
  const tokens: Record<string, string> = { tokA: 'A', tokB: 'B' };
  function twoUsers() {
    let token: string | null = 'tokA';
    const s = stores();
    const svc = (fetchImpl: unknown, extra = {}) => createLibraryService({
      ...s, getToken: () => token, getOwner: async t => tokens[t] ?? null,
      fetchImpl: fetchImpl as typeof fetch, base: 'https://x', ...extra,
    });
    return { s, svc, switchTo: (t: string | null) => { token = t; } };
  }
  const offline = () => vi.fn().mockRejectedValue(new Error('offline'));

  it("A queues offline, B signs in (token written first): no POST of A's pin with B's token, B's list lacks it", async () => {
    const t = twoUsers();
    await t.svc(offline()).togglePinnedGame('steam:620', true);
    expect(t.s.peekQueue()).toEqual([{ kind: 'pin', gameKey: 'steam:620', on: true, owner: 'A' }]);
    t.switchTo('tokB');
    const online = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...LIB, pinnedGames: [] }), { status: 200 }));
    const lib = await t.svc(online).getLibrary();
    await t.svc(online).flushQueue();
    expect(lib.pinnedGames).toEqual([]);
    expect(online.mock.calls.filter(c => String(c[0]).endsWith('pinned-games'))).toEqual([]);
    expect(t.s.peekQueue()).toHaveLength(1); // kept for A
    // B offline: A's cached pin is not shown either.
    expect((await t.svc(offline()).getLibrary()).pinnedGames).toEqual([]);
    expect(await t.svc(offline()).cachedPinnedGames()).toEqual([]);
  });

  it('a flush in flight for A when the session switches to B does not resurrect or send A\'s pin for B', async () => {
    const t = twoUsers();
    t.s.writeQueue([{ kind: 'pin', gameKey: 'steam:1', on: true, owner: 'A' }, { kind: 'pin', gameKey: 'steam:2', on: true, owner: 'A' }]);
    let first = true;
    const fetchImpl = vi.fn().mockImplementation(async () => {
      if (first) { first = false; t.switchTo('tokB'); }
      return new Response(null, { status: 204 });
    });
    await t.svc(fetchImpl).flushQueue();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ headers: expect.objectContaining({ authorization: 'Bearer tokA' }) });
    expect(t.s.peekQueue()).toEqual([{ kind: 'pin', gameKey: 'steam:2', on: true, owner: 'A' }]);
  });

  it('the same user signing back in after expiry gets the queued pin sent', async () => {
    const t = twoUsers();
    await t.svc(offline()).togglePinnedGame('steam:620', true);
    t.switchTo(null);
    await t.svc(offline()).flushQueue();
    expect(t.s.peekQueue()).toHaveLength(1);
    t.switchTo('tokA');
    const online = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await t.svc(online).flushQueue();
    expect(online).toHaveBeenCalledWith('https://x/api/me/pinned-games', expect.objectContaining({ body: JSON.stringify({ gameKey: 'steam:620', on: true }) }));
    expect(t.s.peekQueue()).toEqual([]);
  });

  it('a library response that lands after the session switched is not cached as the new user\'s', async () => {
    const t = twoUsers();
    const fetchImpl = vi.fn().mockImplementation(async () => {
      t.switchTo('tokB');
      return new Response(JSON.stringify({ ...LIB, pinnedGames: [{ gameKey: 'steam:A', pinnedAt: 't' }] }), { status: 200 });
    });
    const lib = await t.svc(fetchImpl).getLibrary();
    expect(lib.pinnedGames).toBeUndefined();
    expect(t.s.peekCache()).toBeNull();
  });
});

describe('latest pin write wins per game', () => {
  const mk = (s: ReturnType<typeof stores>, fetchImpl: ReturnType<typeof vi.fn>) =>
    createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
  const pin = (gameKey: string, on: boolean) => ({ kind: 'pin' as const, gameKey, on, owner: 'u1' });
  const bodies = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map(c => JSON.parse((c[1] as { body: string }).body));

  it('a queued "on" then a direct "off" that succeeds: a later flush never sends "on"', async () => {
    const s = stores();
    s.writeQueue([pin('steam:1', true)]);
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const svc = mk(s, fetchImpl);
    await svc.togglePinnedGame('steam:1', false);
    expect(s.peekQueue()).toEqual([]);
    await svc.flushQueue();
    expect(bodies(fetchImpl)).toEqual([{ gameKey: 'steam:1', on: false }]);
  });

  it('an "on" that fails keeps a later "off" for the same game unsent, in order', async () => {
    const s = stores();
    s.writeQueue([pin('steam:1', true), pin('steam:1', false), pin('steam:2', true)]);
    const fetchImpl = vi.fn().mockImplementation(async (_u: string, init: { body: string }) =>
      new Response(null, { status: JSON.parse(init.body).gameKey === 'steam:1' ? 500 : 204 }));
    await mk(s, fetchImpl).flushQueue();
    expect(bodies(fetchImpl).map(b => b.gameKey)).toEqual(['steam:1', 'steam:2']);
    expect(s.peekQueue()).toEqual([pin('steam:1', true), pin('steam:1', false)]);
  });

  it('repeated offline toggles leave one queue entry per game', async () => {
    const s = stores();
    const svc = mk(s, vi.fn().mockRejectedValue(new Error('offline')));
    for (const on of [true, false, true]) await svc.togglePinnedGame('steam:1', on);
    await svc.togglePinnedGame('steam:2', true);
    expect(s.peekQueue()).toEqual([pin('steam:1', true), pin('steam:2', true)]);
  });

  it('an unknown owner on a successful fetch does not overwrite cached pins', async () => {
    const cached = { ...LIB, pinOwner: 'u1', pinnedGames: [{ gameKey: 'steam:1', pinnedAt: 't' }] };
    const s = stores(cached);
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...LIB, pinnedGames: [{ gameKey: 'steam:9', pinnedAt: 't' }] }), { status: 200 }));
    const svc = createLibraryService({ ...s, getOwner: async () => null, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    await svc.getLibrary();
    expect(s.peekCache()?.pinnedGames).toEqual(cached.pinnedGames);
    expect(s.peekCache()?.pinOwner).toBe('u1');
  });

  it('resolves the owner once per flush', async () => {
    const s = stores();
    s.writeQueue([pin('steam:1', true), pin('steam:2', true), pin('steam:3', true)]);
    const getOwner = vi.fn(async () => 'u1');
    const svc = createLibraryService({ ...s, getOwner, fetchImpl: vi.fn().mockResolvedValue(new Response(null, { status: 204 })) as unknown as typeof fetch, base: 'https://x' });
    await svc.flushQueue();
    expect(getOwner).toHaveBeenCalledTimes(1);
  });
});

describe('pin sync residuals', () => {
  const mk = (s: ReturnType<typeof stores>, fetchImpl: unknown, extra: Record<string, unknown> = {}) =>
    createLibraryService({ ...s, ...extra, fetchImpl: fetchImpl as typeof fetch, base: 'https://x' });
  const pin = (gameKey: string, on: boolean) => ({ kind: 'pin' as const, gameKey, on, owner: 'u1' });

  it('a pin press during a slow flush pushes the optimistic list before the flush finishes', async () => {
    const s = stores();
    s.writeQueue([pin('steam:9', true)]);
    let release!: (r: Response) => void;
    const fetchImpl = vi.fn().mockImplementationOnce(() => new Promise<Response>(r => { release = r; }))
      .mockResolvedValue(new Response(null, { status: 204 }));
    const onPinsChanged = vi.fn();
    const svc = mk(s, fetchImpl, { onPinsChanged });
    const flush = svc.flushQueue();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const press = svc.togglePinnedGame('steam:1', true);
    await vi.waitFor(() => expect(onPinsChanged).toHaveBeenCalledTimes(1));
    expect(s.peekCache()?.pinnedGames?.map(p => p.gameKey)).toEqual(['steam:1']);
    release(new Response(null, { status: 204 }));
    await flush;
    await press;
  });

  it('a stale "on" that times out after a newer "off" succeeded is not enqueued', async () => {
    const s = stores();
    let failOn!: () => void;
    const fetchImpl = vi.fn().mockImplementation((_u: string, init: { body: string }) =>
      JSON.parse(init.body).on
        ? new Promise<Response>((_r, rej) => { failOn = () => rej(new Error('timeout')); })
        : Promise.resolve(new Response(null, { status: 204 })));
    const svc = mk(s, fetchImpl);
    const on = svc.togglePinnedGame('steam:1', true);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const off = svc.togglePinnedGame('steam:1', false);
    failOn();
    await Promise.all([on, off]);
    expect(s.peekQueue()).toEqual([]);
    await svc.flushQueue();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('a slow "on" that later succeeds then a fast "off": requests go out on-then-off, never concurrently', async () => {
    const s = stores();
    const order: string[] = [];
    let inflight = 0, maxInflight = 0;
    let releaseOn!: () => void;
    const fetchImpl = vi.fn().mockImplementation(async (_u: string, init: { body: string }) => {
      const { on } = JSON.parse(init.body);
      inflight++; maxInflight = Math.max(maxInflight, inflight);
      if (on) await new Promise<void>(r => { releaseOn = r; });
      order.push(on ? 'on' : 'off');
      inflight--;
      return new Response(null, { status: 204 });
    });
    const svc = mk(s, fetchImpl);
    const a = svc.togglePinnedGame('steam:1', true);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const b = svc.togglePinnedGame('steam:1', false);
    await new Promise(r => setTimeout(r, 10));
    expect(fetchImpl).toHaveBeenCalledTimes(1); // off waits its turn
    releaseOn();
    await Promise.all([a, b]);
    expect(order).toEqual(['on', 'off']);
    expect(maxInflight).toBe(1);
  });

  it('three rapid toggles send at most the first and the last', async () => {
    const s = stores();
    let releaseFirst!: () => void;
    const sent: boolean[] = [];
    const fetchImpl = vi.fn().mockImplementation(async (_u: string, init: { body: string }) => {
      const { on } = JSON.parse(init.body);
      sent.push(on);
      if (sent.length === 1) await new Promise<void>(r => { releaseFirst = r; });
      return new Response(null, { status: 204 });
    });
    const svc = mk(s, fetchImpl);
    const a = svc.togglePinnedGame('steam:1', true);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const b = svc.togglePinnedGame('steam:1', false);
    const c = svc.togglePinnedGame('steam:1', true);
    await new Promise(r => setTimeout(r, 10));
    releaseFirst();
    await Promise.all([a, b, c]);
    expect(sent).toEqual([true, true]);
  });

  it('a refused older pin does not roll back a newer optimistic write for the same game', async () => {
    const s = stores();
    let respond!: (r: Response) => void;
    const fetchImpl = vi.fn().mockImplementation(() => new Promise<Response>(r => { respond = r; }));
    const svc = mk(s, fetchImpl);
    const a = svc.togglePinnedGame('steam:1', true);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const b = svc.togglePinnedGame('steam:1', true); // newer press, optimistic cache write
    respond(new Response(null, { status: 409 }));
    await a;
    expect(s.peekCache()?.pinnedGames?.map(p => p.gameKey)).toEqual(['steam:1']);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    respond(new Response(null, { status: 204 }));
    await b;
  });
});

describe('the account library response from before and after mods', () => {
  // What Loadkit 0.1.57 parsed: GET /api/me/library with only these fields.
  const V057 = { favorites: ['netflix'], recent: [{ slug: 'spotify', at: '2026-10-24T00:00:00.000Z' }], pinnedGames: [{ gameKey: 'steam:620', pinnedAt: '2026-10-24T00:00:00.000Z' }] };
  // The same response once mods exist: every old field unchanged, two appended.
  const WITH_MODS = {
    ...V057,
    libraryMods: [{ modId: 'they-hunger', addedAt: '2026-10-25T00:00:00.000Z' }],
    modDevices: [{ deviceId: '8a1c4e2f-0000-4000-8000-000000000001', deviceName: 'Steam Deck', mods: [{ modId: 'they-hunger', releaseId: 'r1' }], reportedAt: '2026-10-25T00:00:00.000Z' }],
  };

  it('parses the new response and shows the same library as the old one', async () => {
    for (const body of [V057, WITH_MODS]) {
      const s = stores();
      const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
      const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
      expect(await svc.getLibrary()).toEqual({ ...V057, pinOwner: 'u1' });
      expect(await svc.cachedPinnedGames()).toEqual(['steam:620']);
    }
  });

  it('keeps the mod library and devices out of the cache, which is shown to whoever signs in next', async () => {
    const s = stores();
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify(WITH_MODS), { status: 200 }));
    const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
    await svc.getLibrary();
    expect(Object.keys(s.peekCache()!).sort()).toEqual(['favorites', 'pinOwner', 'pinnedGames', 'recent']);
  });

  it('never carries mod fields out of an older cache, for the same user or another', async () => {
    const old = { ...V057, pinOwner: 'u1', ...{ libraryMods: [{ modId: 'they-hunger', addedAt: 't' }], modDevices: [{ deviceId: 'd' }] } } as LibraryData;
    for (const owner of ['u1', 'u2', null]) {
      const s = { ...stores(old), getOwner: async () => owner };
      const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
      const svc = createLibraryService({ ...s, fetchImpl: fetchImpl as unknown as typeof fetch, base: 'https://x' });
      const shown = await svc.getLibrary();
      expect(Object.keys(shown), String(owner)).not.toContain('libraryMods');
      expect(Object.keys(shown), String(owner)).not.toContain('modDevices');
      expect(shown.favorites).toEqual(['netflix']);
    }
  });
});
