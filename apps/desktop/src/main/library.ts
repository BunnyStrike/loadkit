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
  /** Pin/unpin a game on the account: optimistic in the cache, queued offline like favourites.
   *  Resolves true when the write was accepted or queued, false when it was neither (no session, or refused). */
  togglePinnedGame(gameKey: string, on: boolean): Promise<boolean>;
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
      const genAtSend = pinGeneration.get(`${w.owner}\0${w.gameKey}`);
      const status = await post(token, 'pinned-games', { gameKey: w.gameKey, on: w.on });
      if (status === 400 || status === 409) {
        // A newer press for this game since the send began owns the cache now: do not undo it.
        if (w.on && pinGeneration.get(`${w.owner}\0${w.gameKey}`) === genAtSend) rollBackPinInCache(w.owner, w.gameKey);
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
  /** Latest direct pin press per owner+game; a failed send only queues if it is still the latest. */
  const pinGeneration = new Map<string, number>();
  /** Tail of the direct-send chain per owner+game: sends for one game go out strictly in press order.
   *  Residual: a send that the client timed out (aborted) may still reach the server late; that cannot
   *  be ordered from here. */
  const pinTail = new Map<string, Promise<unknown>>();

  /** Send what is queued. Pins go out only under the user who made them (checked right before each send);
   *  other users' pins stay queued for when that user signs in again. Writes enqueued mid-flush are kept. */
  function flushQueue(): Promise<void> {
    if (flushing) return flushing;
    flushing = (async () => {
      const pending = deps.readQueue();
      if (pending.length === 0) return;
      const keep: QueuedWrite[] = [];
      let refused = false;
      // Once a write for a game is kept, every later write for that game stays unsent and in order,
      // so a stale "on" can never overtake an "off" that is still waiting behind a failure.
      const blocked = new Set<string>();
      // The owner is resolved once per flush (per token); the token is still re-checked before each send.
      let resolved: { token: string; owner: Promise<string | null> } | null = null;
      for (const w of pending) {
        const token = deps.getToken();
        if (!token) { keep.push(w); if (w.kind === 'pin') blocked.add(`${w.owner}\0${w.gameKey}`); continue; }
        if (w.kind === 'pin') {
          const id = `${w.owner}\0${w.gameKey}`;
          if (blocked.has(id)) { keep.push(w); continue; }
          if (!resolved || resolved.token !== token) resolved = { token, owner: deps.getOwner(token) };
          const owner = await resolved.owner;
          // Re-check after the await: the session may have switched while we resolved the owner.
          if (owner !== w.owner || deps.getToken() !== token) { keep.push(w); blocked.add(id); continue; }
        }
        const r = await send(token, w);
        if (r.refusedPin) refused = true;
        if (!r.done) { keep.push(w); if (w.kind === 'pin') blocked.add(`${w.owner}\0${w.gameKey}`); }
      }
      // The queue is append-only, so anything beyond `pending.length` arrived mid-flush.
      deps.writeQueue([...keep, ...deps.readQueue().slice(pending.length)]);
      // Only now is the refused pin out of the queue, so the pushed list cannot re-show it.
      if (refused) deps.onPinsChanged?.();
    })().finally(() => { flushing = null; });
    return flushing;
  }

  /** The cache as seen by `owner`: another user's pins are hidden. A cache written before the mod library had its own
   *  store (or by a build that kept these fields) never carries mod fields onward. */
  function forOwner(data: LibraryData, owner: string | null): LibraryData {
    const { libraryMods: _mods, modDevices: _devices, ...clean } = data as LibraryData & { libraryMods?: unknown; modDevices?: unknown };
    if (owner && clean.pinOwner === owner) return clean;
    const { pinnedGames: _p, pinOwner: _o, ...rest } = clean;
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
        // The mod library and its devices are main/mods/library-sync.ts's: they never enter this cache or the renderer's library.
        const { pinnedGames: serverPins, libraryMods: _mods, modDevices: _devices, ...rest } = data as LibraryData & { libraryMods?: unknown; modDevices?: unknown };
        // The session may have changed while this was in flight: these would be the old user's pins.
        if (deps.getToken() !== token) return rest;
        let merged: LibraryData = rest;
        if (!owner) {
          // Whose pins these are is unknown: keep whatever pins the cache already holds, write none.
          const prev = deps.readCache();
          if (prev?.pinnedGames && prev.pinOwner) merged = { ...rest, pinnedGames: prev.pinnedGames, pinOwner: prev.pinOwner };
        } else {
          // Pins still waiting to be sent are newer than what the server just told us.
          const pending = deps.readQueue().filter((w): w is PinWrite => w.kind === 'pin' && w.owner === owner);
          if (serverPins || pending.length > 0) {
            merged = pending.reduce<LibraryData>((d, w) => withPin(d, owner, w.gameKey, w.on), { ...rest, pinnedGames: serverPins ?? [], pinOwner: owner });
          }
        }
        deps.writeCache(merged);
        // Retry anything still queued now that we know the API is reachable.
        if (deps.readQueue().length > 0) void flushQueue();
        return owner ? merged : rest;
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
      if (!token) return false;
      const owner = await deps.getOwner(token);
      // Cannot attribute the pin to a user, so it must not be queued - and the caller must hear about it.
      if (!owner) throw new PinUnavailableError();
      const id = `${owner}\0${gameKey}`;
      const gen = (pinGeneration.get(id) ?? 0) + 1;
      pinGeneration.set(id, gen);
      // Optimistic first: the user sees the press immediately, even while a flush is in flight.
      deps.writeCache(withPin(deps.readCache() ?? EMPTY, owner, gameKey, on));
      deps.onPinsChanged?.();
      const w: PinWrite = { kind: 'pin', gameKey, on, owner };
      // A flush that is mid-air may still hold an older write for this game; let it finish before touching the queue.
      if (flushing) await flushing.catch(() => undefined);
      // Latest write wins: older queued writes for this game must never be sent after this one.
      deps.writeQueue(deps.readQueue().filter(q => !(q.kind === 'pin' && q.owner === owner && q.gameKey === gameKey)));
      // Sent under the token the owner was resolved for, never a later session's.
      const prev = pinTail.get(id);
      const run: Promise<{ done: boolean; refusedPin?: boolean; skipped?: boolean }> = (async () => {
        await prev?.catch(() => undefined);
        // Superseded before its turn: collapse to the newest press, send nothing.
        if (pinGeneration.get(id) !== gen) return { done: true, skipped: true };
        return send(token, w);
      })();
      pinTail.set(id, run);
      const r = await run.finally(() => { if (pinTail.get(id) === run) pinTail.delete(id); });
      // A newer press for this game superseded this one while it was in flight: do not queue a stale write.
      if (!r.done && pinGeneration.get(id) === gen) enqueue(w);
      if (r.refusedPin) deps.onPinsChanged?.(); // rolled back: push the corrected list
      return !r.refusedPin;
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
