import type { LibraryData } from '../shared/types';

export type QueuedWrite =
  | { kind: 'favorite'; slug: string; on: boolean }
  | { kind: 'launch'; slug: string }
  | { kind: 'pin'; gameKey: string; on: boolean };

export interface LibraryDeps {
  getToken(): string | null;
  readCache(): LibraryData | null;
  writeCache(d: LibraryData): void;
  readQueue(): QueuedWrite[];
  writeQueue(q: QueuedWrite[]): void;
  fetchImpl?: typeof fetch;
  base?: string;
  /** A queued pin was refused by the server and rolled back out of the cache; the list changed. */
  onPinRolledBack?(): void;
}

export interface LibraryService {
  getLibrary(): Promise<LibraryData>;
  toggleFavorite(slug: string, on: boolean): Promise<void>;
  recordLaunch(slug: string): Promise<void>;
  /** Pin/unpin a game on the account: optimistic in the cache, queued offline like favourites. */
  togglePinnedGame(gameKey: string, on: boolean): Promise<void>;
  flushQueue(): Promise<void>;
  /** Pinned keys from the local cache (newest first); no network. */
  cachedPinnedGames(): string[];
  /** The account changed: forget queued pins and cached pins so they can never reach or show on another account. */
  discardPins(): void;
}

const DEFAULT_BASE = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';
const TIMEOUT_MS = 6000;
const EMPTY: LibraryData = { favorites: [], recent: [] };

export function createLibraryService(deps: LibraryDeps): LibraryService {
  const doFetch = deps.fetchImpl ?? fetch;
  const base = deps.base ?? DEFAULT_BASE;

  function authHeaders(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  }

  /** POST a write; the HTTP status, or 0 on a network failure/timeout. */
  async function post(token: string, path: string, body: unknown): Promise<number> {
    try {
      const res = await doFetch(`${base}/api/me/${path}`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.status;
    } catch {
      return 0;
    }
  }

  /** The cache with a pin applied (newest first, no duplicates); null when there is no cache to edit. */
  function withPin(data: LibraryData, gameKey: string, on: boolean): LibraryData {
    const rest = (data.pinnedGames ?? []).filter(p => p.gameKey !== gameKey);
    return { ...data, pinnedGames: on ? [{ gameKey, pinnedAt: new Date().toISOString() }, ...rest] : rest };
  }

  function applyPinToCache(gameKey: string, on: boolean): void {
    deps.writeCache(withPin(deps.readCache() ?? EMPTY, gameKey, on));
  }

  function enqueue(w: QueuedWrite): void {
    deps.writeQueue([...deps.readQueue(), w]);
  }

  /** True when the write is finished with: delivered, or (pins only) permanently refused by the
   *  server (400 bad key, 409 over the pin cap), which no retry can fix. False means retry later. */
  async function send(token: string, w: QueuedWrite): Promise<boolean> {
    if (w.kind === 'pin') {
      const status = await post(token, 'pinned-games', { gameKey: w.gameKey, on: w.on });
      if (status === 400 || status === 409) {
        // The server refused: undo the optimistic pin so the cache matches it.
        if (w.on) applyPinToCache(w.gameKey, false);
        deps.onPinRolledBack?.();
        return true;
      }
      return status >= 200 && status < 300;
    }
    const status = w.kind === 'favorite'
      ? await post(token, 'favorites', { slug: w.slug, on: w.on })
      : await post(token, 'launched', { slug: w.slug });
    return status >= 200 && status < 300;
  }

  let flushing: Promise<void> | null = null;

  /** Send what is queued. Writes enqueued while this runs are kept: only what was sent is removed. */
  function flushQueue(): Promise<void> {
    if (flushing) return flushing;
    flushing = (async () => {
      const token = deps.getToken();
      if (!token) return;
      const pending = deps.readQueue();
      if (pending.length === 0) return;
      const stillFailing: QueuedWrite[] = [];
      for (const w of pending) {
        if (!(await send(token, w))) stillFailing.push(w);
      }
      // The queue is append-only, so anything beyond `pending.length` arrived mid-flush.
      deps.writeQueue([...stillFailing, ...deps.readQueue().slice(pending.length)]);
    })().finally(() => { flushing = null; });
    return flushing;
  }

  return {
    async getLibrary() {
      const token = deps.getToken();
      if (!token) return EMPTY;
      try {
        const res = await doFetch(`${base}/api/me/library`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`library ${res.status}`);
        const data = (await res.json()) as LibraryData;
        if (!Array.isArray(data?.favorites) || !Array.isArray(data?.recent)) throw new Error('malformed');
        // Pins still waiting to be sent are newer than what the server just told us.
        const pending = deps.readQueue().filter((w): w is Extract<QueuedWrite, { kind: 'pin' }> => w.kind === 'pin');
        const merged = pending.reduce((d, w) => withPin(d, w.gameKey, w.on), data);
        deps.writeCache(merged);
        // Retry anything still queued now that we know the API is reachable.
        if (deps.readQueue().length > 0) void flushQueue();
        return merged;
      } catch {
        return deps.readCache() ?? EMPTY;
      }
    },

    async toggleFavorite(slug, on) {
      const token = deps.getToken();
      if (!token) return;
      const w: QueuedWrite = { kind: 'favorite', slug, on };
      if (!(await send(token, w))) enqueue(w);
    },

    async recordLaunch(slug) {
      const token = deps.getToken();
      if (!token) return;
      const w: QueuedWrite = { kind: 'launch', slug };
      if (!(await send(token, w))) enqueue(w);
    },

    async togglePinnedGame(gameKey, on) {
      const token = deps.getToken();
      if (!token) return;
      applyPinToCache(gameKey, on);
      const w: QueuedWrite = { kind: 'pin', gameKey, on };
      if (!(await send(token, w))) enqueue(w);
    },

    flushQueue,

    cachedPinnedGames: () => (deps.readCache()?.pinnedGames ?? []).map(p => p.gameKey),

    discardPins() {
      deps.writeQueue(deps.readQueue().filter(w => w.kind !== 'pin'));
      const cache = deps.readCache();
      if (cache?.pinnedGames) {
        const { pinnedGames: _dropped, ...rest } = cache;
        deps.writeCache(rest);
      }
    },
  };
}
