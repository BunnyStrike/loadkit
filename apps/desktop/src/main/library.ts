import type { LibraryData } from '../shared/types';

export type QueuedWrite =
  | { kind: 'favorite'; slug: string; on: boolean }
  | { kind: 'launch'; slug: string }
  /** `owner` is the user id of the session the pin was made under; it is only ever sent under that same user. */
  | { kind: 'pin'; gameKey: string; on: boolean; owner: string };

export interface LibraryDeps {
  getToken(): string | null;
  /** The user id behind `token` (null when unknown, e.g. offline with no remembered session). Must be
   *  stable per user across sign-ins; resolved per token so a session switch can never be mis-attributed. */
  getOwner(token: string): Promise<string | null>;
  readCache(): LibraryData | null;
  writeCache(d: LibraryData): void;
  readQueue(): QueuedWrite[];
  writeQueue(q: QueuedWrite[]): void;
  fetchImpl?: typeof fetch;
  base?: string;
  /** The pinned list changed outside a renderer call (optimistic apply, or a refused pin rolled back). */
  onPinsChanged?(): void;
}

export interface LibraryService {
  getLibrary(): Promise<LibraryData>;
  toggleFavorite(slug: string, on: boolean): Promise<void>;
  recordLaunch(slug: string): Promise<void>;
  /** Pin/unpin a game on the account: optimistic in the cache, queued offline like favourites. */
  togglePinnedGame(gameKey: string, on: boolean): Promise<void>;
  flushQueue(): Promise<void>;
  /** Pinned keys from the cache for the current session's user (newest first); no network. */
  cachedPinnedGames(): Promise<string[]>;
}

const DEFAULT_BASE = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com';
const TIMEOUT_MS = 6000;
const EMPTY: LibraryData = { favorites: [], recent: [] };

/** The pin could not be recorded (the account owner could not be resolved). Nothing was cached or queued. */
export class PinUnavailableError extends Error {
  readonly code = 'pin-unavailable';
  constructor() { super('pin-unavailable'); this.name = 'PinUnavailableError'; }
}

type PinWrite = Extract<QueuedWrite, { kind: 'pin' }>;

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

  /** `data` with a pin applied (newest first, no duplicates), pins owned by `owner`. Another owner's pins are never carried over. */
  function withPin(data: LibraryData, owner: string, gameKey: string, on: boolean): LibraryData {
    const mine = data.pinOwner === owner ? (data.pinnedGames ?? []) : [];
    const rest = mine.filter(p => p.gameKey !== gameKey);
    return { ...data, pinOwner: owner, pinnedGames: on ? [{ gameKey, pinnedAt: new Date().toISOString() }, ...rest] : rest };
  }

  /** Undo an optimistic pin, only if the cache still belongs to `owner`. */
  function rollBackPinInCache(owner: string, gameKey: string): void {
    const cache = deps.readCache();
    if (cache && cache.pinOwner === owner) deps.writeCache(withPin(cache, owner, gameKey, false));
  }

  function enqueue(w: QueuedWrite): void {
    deps.writeQueue([...deps.readQueue(), w]);
  }

  /** True when the write is finished with: delivered, or (pins only) permanently refused by the
   *  server (400 bad key, 409 over the pin cap), which no retry can fix. False means retry later. */
  async function send(token: string, w: QueuedWrite): Promise<{ done: boolean; refusedPin?: boolean }> {
    if (w.kind === 'pin') {
      const status = await post(token, 'pinned-games', { gameKey: w.gameKey, on: w.on });
      if (status === 400 || status === 409) {
        if (w.on) rollBackPinInCache(w.owner, w.gameKey);
        return { done: true, refusedPin: true };
      }
      return { done: status >= 200 && status < 300 };
    }
    const status = w.kind === 'favorite'
      ? await post(token, 'favorites', { slug: w.slug, on: w.on })
      : await post(token, 'launched', { slug: w.slug });
    return { done: status >= 200 && status < 300 };
  }

  let flushing: Promise<void> | null = null;

  /** Send what is queued. Pins go out only under the user who made them (checked right before each send);
   *  other users' pins stay queued for when that user signs in again. Writes enqueued mid-flush are kept. */
  function flushQueue(): Promise<void> {
    if (flushing) return flushing;
    flushing = (async () => {
      const pending = deps.readQueue();
      if (pending.length === 0) return;
      const keep: QueuedWrite[] = [];
      let refused = false;
      for (const w of pending) {
        const token = deps.getToken();
        if (!token) { keep.push(w); continue; }
        if (w.kind === 'pin') {
          const owner = await deps.getOwner(token);
          // Re-check after the await: the session may have switched while we resolved the owner.
          if (owner !== w.owner || deps.getToken() !== token) { keep.push(w); continue; }
        }
        const r = await send(token, w);
        if (r.refusedPin) refused = true;
        if (!r.done) keep.push(w);
      }
      // The queue is append-only, so anything beyond `pending.length` arrived mid-flush.
      deps.writeQueue([...keep, ...deps.readQueue().slice(pending.length)]);
      // Only now is the refused pin out of the queue, so the pushed list cannot re-show it.
      if (refused) deps.onPinsChanged?.();
    })().finally(() => { flushing = null; });
    return flushing;
  }

  /** The cache as seen by `owner`: another user's pins are hidden. */
  function forOwner(data: LibraryData, owner: string | null): LibraryData {
    if (owner && data.pinOwner === owner) return data;
    const { pinnedGames: _p, pinOwner: _o, ...rest } = data;
    return rest;
  }

  return {
    async getLibrary() {
      const token = deps.getToken();
      if (!token) return EMPTY;
      const owner = await deps.getOwner(token);
      try {
        const res = await doFetch(`${base}/api/me/library`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`library ${res.status}`);
        const data = (await res.json()) as LibraryData;
        if (!Array.isArray(data?.favorites) || !Array.isArray(data?.recent)) throw new Error('malformed');
        const { pinnedGames: serverPins, ...rest } = data;
        // The session may have changed while this was in flight: these would be the old user's pins.
        if (deps.getToken() !== token) return rest;
        let merged: LibraryData = rest;
        if (owner) {
          // Pins still waiting to be sent are newer than what the server just told us.
          const pending = deps.readQueue().filter((w): w is PinWrite => w.kind === 'pin' && w.owner === owner);
          if (serverPins || pending.length > 0) {
            merged = pending.reduce<LibraryData>((d, w) => withPin(d, owner, w.gameKey, w.on), { ...rest, pinnedGames: serverPins ?? [], pinOwner: owner });
          }
        }
        deps.writeCache(merged);
        // Retry anything still queued now that we know the API is reachable.
        if (deps.readQueue().length > 0) void flushQueue();
        return merged;
      } catch {
        const cached = deps.readCache();
        return cached ? forOwner(cached, owner) : EMPTY;
      }
    },

    async toggleFavorite(slug, on) {
      const token = deps.getToken();
      if (!token) return;
      const w: QueuedWrite = { kind: 'favorite', slug, on };
      if ((await send(token, w)).done === false) enqueue(w);
    },

    async recordLaunch(slug) {
      const token = deps.getToken();
      if (!token) return;
      const w: QueuedWrite = { kind: 'launch', slug };
      if ((await send(token, w)).done === false) enqueue(w);
    },

    async togglePinnedGame(gameKey, on) {
      const token = deps.getToken();
      if (!token) return;
      const owner = await deps.getOwner(token);
      // Cannot attribute the pin to a user, so it must not be queued - and the caller must hear about it.
      if (!owner) throw new PinUnavailableError();
      deps.writeCache(withPin(deps.readCache() ?? EMPTY, owner, gameKey, on));
      deps.onPinsChanged?.();
      const w: PinWrite = { kind: 'pin', gameKey, on, owner };
      // Sent under the token the owner was resolved for, never a later session's.
      const r = await send(token, w);
      if (!r.done) enqueue(w);
      if (r.refusedPin) deps.onPinsChanged?.(); // rolled back: push the corrected list
    },

    flushQueue,

    async cachedPinnedGames() {
      const token = deps.getToken();
      const owner = token ? await deps.getOwner(token) : null;
      const cache = deps.readCache();
      return owner && cache?.pinOwner === owner ? (cache.pinnedGames ?? []).map(p => p.gameKey) : [];
    },
  };
}
