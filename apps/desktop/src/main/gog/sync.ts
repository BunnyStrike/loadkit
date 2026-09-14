import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { GogAccountApi, GogLibraryState } from '../../shared/gog';
import type { createGogAccountService } from './account';
import type { GogAccountStore } from './account-store';
import { GogError } from './provider';
import { snapshotSchema, GogCloudError, type GogCloudClient, type GogSnapshot } from './cloud';
const cacheSchema = z
  .object({ owner: z.string().min(1), sessionHash: z.string(), snapshot: snapshotSchema })
  .strict();
export type GogCloudCache = z.infer<typeof cacheSchema>;
interface Dependencies {
  getToken(): string | null;
  getSession(): Promise<{ userId: string } | null>;
  local: ReturnType<typeof createGogAccountService>;
  store: GogAccountStore;
  cloud: GogCloudClient;
  readCache(): unknown;
  writeCache(value: GogCloudCache): void;
  clearCache(): void;
  now?: () => number;
  syncEnabled?: () => Promise<boolean>;
  snapshotSchema?: typeof snapshotSchema;
}
export function createGogSyncService(
  d: Dependencies,
): GogAccountApi & { clear(): void; getEpoch(): number } {
  const validateCache = d.snapshotSchema ? z.object({ owner: z.string().min(1), sessionHash: z.string(), snapshot: d.snapshotSchema }).strict() : cacheSchema;
  let epoch = 0,
    fetchedAt = 0,
    attemptedAt = 0;
  let memory: GogCloudCache | null = null;
  let active: symbol | null = null;
  let reading: Promise<GogLibraryState> | null = null;
  let pending: {
    id: string;
    revision: string | null;
    online: boolean;
    owner: string;
    token: string;
  } | null = null;
  const enabled = () => d.syncEnabled?.() ?? Promise.resolve(true);
  const now = () => (d.now ?? Date.now)();
  function clear() {
    epoch++;
    pending = null;
    reading = null;
    active = null;
    memory = null;
    fetchedAt = 0;
    attemptedAt = 0;
    d.local.clear();
    d.clearCache();
  }
  function cached() {
    if (memory) return memory;
    const result = validateCache.safeParse(d.readCache());
    return result.success ? result.data : null;
  }
  async function context(live = false) {
    const token = d.getToken(),
      version = epoch;
    if (!token) throw new GogError('session');
    const session = await d.getSession();
    if (version !== epoch || token !== d.getToken()) throw new GogError('session');
    const sessionHash = createHash('sha256').update(token).digest('hex'),
      cache = cached(),
      record = d.store.read();
    const offlineOwner =
      cache?.sessionHash === sessionHash
        ? cache.owner
        : record?.sessionHash === sessionHash
          ? record.owner
          : null;
    const owner = session?.userId ?? (!live ? offlineOwner : null);
    if (!owner) throw new GogError('session');
    return { token, version, sessionHash, owner };
  }
  type Context = Awaited<ReturnType<typeof context>>;
  function check(c: Context) {
    if (c.token !== d.getToken() || c.version !== epoch) throw new GogError('cancelled');
  }
  function cacheFor(c: Context) {
    const cache = cached();
    return cache?.owner === c.owner && cache.sessionHash === c.sessionHash ? cache.snapshot : null;
  }
  function recordFor(c: Context) {
    const record = d.store.read();
    return record?.owner === c.owner && record.sessionHash === c.sessionHash ? record : null;
  }
  function remember(c: Context, snapshot: GogSnapshot) {
    check(c);
    memory = { owner: c.owner, sessionHash: c.sessionHash, snapshot };
    // Disk caching is optional; a successful server read must remain usable without it.
    try {
      d.writeCache(memory);
    } catch {
      /* keep this session's in-memory snapshot */
    }
    fetchedAt = now();
  }
  async function read(c: Context) {
    const snapshot = await d.cloud.read(c.token);
    check(c);
    remember(c, snapshot);
    const record = recordFor(c);
    // A stable generation binds this authorization to one connection lifecycle, not just a GOG id.
    if (
      record?.cloudGeneration &&
      (record.cloudGeneration !== snapshot.connection?.generation ||
        record.credentials.userId !== snapshot.connection.userId)
    )
      d.local.clear();
    return snapshot;
  }
  function bound(c: Context, s: GogSnapshot | null) {
    const r = recordFor(c);
    return (
      !!r?.cloudGeneration &&
      r.cloudGeneration === s?.connection?.generation &&
      r.credentials.userId === s.connection.userId
    );
  }
  async function view(c: Context, offline = false): Promise<GogLibraryState> {
    const local = await d.local.getLibrary();
    check(c);
    const snapshot = cacheFor(c),
      authorized = bound(c, snapshot);
    if (snapshot?.connection) {
      const state = authorized
        ? local
        : {
            available: d.store.available(),
            connection: {
              userId: snapshot.connection.userId,
              username: snapshot.connection.username,
              lastSyncedAt: snapshot.receivedAt,
              status: 'ready' as const,
            },
            games: snapshot.games,
            source: 'cloud' as const,
          };
      return {
        ...state,
        connection: state.connection
          ? { ...state.connection, lastSyncedAt: snapshot.receivedAt }
          : null,
        games: snapshot.games,
        source: 'cloud',
        accountSync: offline ? 'offline' : 'saved',
        authorizedOnDevice: authorized,
        canSaveToAccount:
          !!local.connection &&
          local.connection.userId === snapshot.connection.userId &&
          !authorized,
      };
    }
    return {
      ...local,
      accountSync: offline ? 'offline' : 'local',
      authorizedOnDevice: !!local.connection,
      canSaveToAccount: !!local.connection,
    };
  }
  async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active) throw new GogError('busy');
    const operation = Symbol();
    active = operation;
    try {
      return await fn();
    } catch (error) {
      if (active === operation) fetchedAt = 0;
      throw error;
    } finally {
      if (active === operation) active = null;
    }
  }
  async function upload(c: Context, s: GogSnapshot, replace: boolean) {
    if (!(await enabled())) return view(c);
    check(c);
    const local = await d.local.getLibrary();
    check(c);
    if (!local.connection || local.connection.status !== 'ready') throw new GogCloudError();
    const next = await d.cloud.write(c.token, {
      expectedRevision: s.revision,
      connection: { userId: local.connection.userId, username: local.connection.username },
      games: local.games.map(({ appId, name }) => ({ appId, name })),
      replace,
    });
    check(c);
    const record = recordFor(c);
    if (!record || record.credentials.userId !== next.connection?.userId)
      throw new GogError('cancelled');
    d.store.write({ ...record, cloudGeneration: next.connection.generation });
    remember(c, next);
    return view(c);
  }
  async function refresh(c: Context, s: GogSnapshot) {
    if (!bound(c, s) || !(await enabled())) return view(c);
    check(c);
    attemptedAt = now();
    const state = await d.local.refresh();
    check(c);
    if (state.connection?.status === 'ready') return upload(c, s, false);
    return view(c);
  }
  return {
    clear,
    getEpoch: () => epoch + d.local.getEpoch(),
    async getLibrary() {
      let c: Context | undefined;
      try {
        c = await context();
        if (reading) {
          const state = await reading;
          check(c);
          return state;
        }
        if (active || pending) return await view(c);
        const request = run(async () => {
          const snapshot = cacheFor(c!);
          const s = snapshot && now() - fetchedAt < 30000 ? snapshot : await read(c!);
          const record = recordFor(c!);
          const syncing = await enabled();
          check(c!);
          // Only a never-synced account is migrated automatically. Tombstones and a
          // different cloud identity always require a deliberate reconnect/save.
          if (syncing && record && !record.cloudGeneration && s.revision === null && record.status === 'ready')
            return upload(c!, s, false);
          if (
            syncing &&
            bound(c!, s) &&
            record?.status !== 'expired' &&
            now() - Date.parse(record?.lastSyncedAt ?? '1970-01-01') >= 15 * 60000 &&
            now() - attemptedAt >= 60000
          )
            return refresh(c!, s);
          return view(c!);
        });
        reading = request;
        try {
          return await request;
        } finally {
          if (reading === request) reading = null;
        }
      } catch {
        if (c) {
          try {
            return await view(c, true);
          } catch {
            /* session changed */
          }
        }
        return {
          available: d.store.available(),
          connection: null,
          games: [],
          source: 'unavailable',
          accountSync: 'offline',
          authorizedOnDevice: false,
        };
      }
    },
    connect: () =>
      run(async () => {
        const c = await context(true);
        let snapshot: GogSnapshot | null = null;
        try {
          snapshot = await read(c);
        } catch (error) {
          if (!(error instanceof GogCloudError) || error.code !== 'unavailable') throw error;
          check(c);
        }
        const candidate = await d.local.connect();
        check(c);
        pending = {
          id: candidate.id,
          revision: snapshot?.revision ?? null,
          online: !!snapshot,
          owner: c.owner,
          token: c.token,
        };
        return candidate;
      }),
    confirm: (id, replace) =>
      run(async () => {
        const c = await context(true),
          candidate = pending;
        if (
          !candidate ||
          candidate.id !== id ||
          candidate.owner !== c.owner ||
          candidate.token !== c.token
        )
          throw new GogError('cancelled');
        const snapshot = cacheFor(c);
        if (candidate.online && (!snapshot || snapshot.revision !== candidate.revision))
          throw new GogCloudError('conflict');
        if (snapshot?.connection && !replace) throw new GogCloudError('conflict');
        await d.local.confirm(id, !!recordFor(c));
        check(c);
        pending = null;
        return candidate.online && snapshot ? upload(c, snapshot, replace) : view(c, true);
      }),
    async cancel() {
      epoch++;
      pending = null;
      await d.local.cancel();
    },
    refresh: () =>
      run(async () => {
        const c = await context(true);
        let snapshot: GogSnapshot;
        try {
          snapshot = await read(c);
        } catch (error) {
          if (!(error instanceof GogCloudError) || error.code !== 'unavailable') throw error;
          check(c);
          if (recordFor(c) && await enabled()) {
            await d.local.refresh();
            check(c);
          }
          return view(c, true);
        }
        const record = recordFor(c);
        if (record && !record.cloudGeneration && !snapshot.connection && snapshot.revision === null && await enabled()) {
          await d.local.refresh();
          check(c);
          const state = await d.local.getLibrary();
          return state.connection?.status === 'ready' ? upload(c, snapshot, false) : view(c);
        }
        return refresh(c, snapshot);
      }),
    save: () =>
      run(async () => {
        const c = await context(true),
          s = await read(c),
          r = recordFor(c);
        if (!r || (s.connection && s.connection.userId !== r.credentials.userId))
          throw new GogCloudError('conflict');
        if (!(await enabled())) return view(c);
        check(c);
        if (r.status !== 'ready') {
          await d.local.refresh();
          check(c);
        }
        return upload(c, s, false);
      }),
    async disconnect() {
      epoch++;
      pending = null;
      await d.local.disconnect();
    },
    disconnectEverywhere: () =>
      run(async () => {
        const c = await context(true),
          s = await read(c);
        const removed = await d.cloud.disconnect(c.token, s.revision);
        check(c);
        d.local.clear();
        pending = null;
        remember(c, removed);
        epoch++;
      }),
  };
}
