import { createHash, randomUUID } from 'node:crypto';
import type { GogLocalApi, GogLibraryState, GogLinkState } from '../../shared/gog';
import type { GogAccountStore, GogRecord } from './account-store';
import { GogError, type GogProvider, type GogCredentials } from './provider';
interface Dependencies {
  getToken(): string | null;
  getSession(): Promise<{ userId: string } | null>;
  store: GogAccountStore;
  provider: GogProvider;
  login(signal: AbortSignal): Promise<string>;
  now?: () => number;
}
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
export interface GogInstallCredentialLease {
  credentials: GogCredentials;
  assertCurrent(): void;
  saveCredentials(credentials: GogCredentials): Promise<void>;
  release(): void;
}
export function createGogAccountService(deps: Dependencies): GogLocalApi & {
  clear(): void; getEpoch(): number;
  acquireInstallLease(owner: string, accountId: string, gameId: string, signal: AbortSignal, recover?: (save: (credentials: GogCredentials) => Promise<void>) => Promise<void>): Promise<GogInstallCredentialLease>;
  /** Put logins a crash left on disk back in the store. Local only, no network, so it can run at startup.
   *  `accountId` is null when no GOG account is connected for this session. */
  recoverLogins(recover: (accountId: string | null, save: (credentials: GogCredentials) => Promise<void>) => Promise<void>): Promise<void>;
  /** Offline-launch credentials: the stored record as-is. No network, no token refresh, no busy slot,
   *  no ownership refresh, and saveCredentials always rejects (nothing may be rotated while offline). */
  readOfflineLease(owner: string, accountId: string): Promise<GogInstallCredentialLease>;
  /** The Loadkit user for the current token: the live session, or (session unavailable) the owner of the stored
   *  record bound to this exact session hash. Null when neither exists. */
  resolveOwner(): Promise<string | null>;
} {
  let epoch = 0;
  let operation: AbortController | null = null;
  let liveSync: string | null = null;
  let candidate: (GogLinkState & { credentials: GogCredentials; owner: string; sessionHash: string; epoch: number }) | null = null;
  const now = () => (deps.now ?? Date.now)();
  const empty = (): GogLibraryState => ({ available: deps.store.available(), connection: null, games: [], source: 'unavailable' });
  function invalidate() { epoch++; operation?.abort(); operation = null; candidate = null; }
  function clear() { invalidate(); liveSync = null; deps.store.clear(); }
  async function context(live: boolean) {
    const token = deps.getToken();
    const revision = epoch;
    if (!token) throw new GogError('session');
    const session = await deps.getSession();
    if (deps.getToken() !== token || revision !== epoch) throw new GogError('session');
    const record = deps.store.read();
    const sessionHash = hash(token);
    const owner = session?.userId ?? (!live && record?.sessionHash === sessionHash ? record.owner : null);
    if (!owner) throw new GogError('session');
    return { token, owner, sessionHash, revision, record: record?.sessionHash === sessionHash && record.owner === owner ? record : null };
  }
  type Context = Awaited<ReturnType<typeof context>>;
  function check(c: Context) { if (epoch !== c.revision || deps.getToken() !== c.token) throw new GogError('cancelled'); }
  function view(record: GogRecord): GogLibraryState {
    return { available: deps.store.available(), connection: { userId: record.credentials.userId, username: record.username, lastSyncedAt: record.lastSyncedAt, status: record.status },
      games: record.games.map(({ appId, name }) => ({ appId, name })), source: record.status === 'ready' && liveSync === record.lastSyncedAt ? 'live' : 'cache' };
  }
  async function run<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (operation) throw new GogError('busy');
    const current = new AbortController(); operation = current;
    try { return await fn(current.signal); }
    catch (error) { throw error instanceof GogError ? error : new GogError(); }
    finally { if (operation === current) operation = null; }
  }
  async function sync(c: Context, record: GogRecord, signal: AbortSignal): Promise<GogLibraryState> {
    let next = record;
    try {
      if (next.credentials.expiresAt <= now() + 60_000) {
        const credentials = await deps.provider.refresh(next.credentials, signal); check(c);
        next = { ...next, credentials };
        // Persist rotation immediately; a later library outage must not lose the new refresh token.
        deps.store.write(next);
      }
      const games = await deps.provider.library(next.credentials, signal); check(c);
      next = { ...next, games, status: 'ready', lastSyncedAt: new Date(now()).toISOString() };
      deps.store.write(next); liveSync = next.lastSyncedAt;
    } catch (error) {
      check(c);
      if (error instanceof GogError && (error.code === 'storage' || error.code === 'cancelled')) throw error;
      next = { ...next, status: error instanceof GogError && error.code === 'expired' ? 'expired' : 'error' };
      deps.store.write(next);
    }
    return view(next);
  }
  /** A login file left by a crash may predate a later refresh. Saving it then would replace a working token with a used one. */
  const older = (left: GogCredentials, saved: GogCredentials) => left.expiresAt < saved.expiresAt - 1000;
  return {
    clear, getEpoch: () => epoch,
    async recoverLogins(recover) {
      // With the keychain locked, a connected account looks like none at all, and its login would be thrown away.
      if (!deps.store.available()) throw new GogError('storage');
      if (operation) throw new GogError('busy');
      const controller = new AbortController(); operation = controller;
      try {
        const token = deps.getToken(), revision = epoch;
        const current = () => {
          const record = deps.store.read();
          return token && epoch === revision && deps.getToken() === token && record?.sessionHash === hash(token) ? record : null;
        };
        const accountId = current()?.credentials.userId ?? null;
        await recover(accountId, async credentials => {
          const record = current();
          if (!record || record.credentials.userId !== credentials.userId) throw new GogError('session');
          if (!older(credentials, record.credentials)) deps.store.write({ ...record, credentials });
        });
      } finally { if (operation === controller) operation = null; }
    },
    async acquireInstallLease(owner, accountId, gameId, signal, recover) {
      if (operation) throw new GogError('busy');
      const controller = new AbortController(); operation = controller;
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      let released = false;
      const release = () => {
        released = true;
        signal.removeEventListener('abort', abort);
        if (operation === controller) operation = null;
      };
      try {
        const c = await context(true);
        if (controller.signal.aborted) throw new GogError('cancelled');
        if (c.owner !== owner || c.record?.credentials.userId !== accountId) throw new GogError('session');
        // Restore a crash-left rotation before trying to refresh the old token.
        await recover?.(async credentials => {
          check(c);
          if (credentials.userId !== accountId || controller.signal.aborted) throw new GogError('cancelled');
          const record = deps.store.read();
          if (!record || record.owner !== owner || record.sessionHash !== c.sessionHash || record.credentials.userId !== accountId) throw new GogError('session');
          if (!older(credentials, record.credentials)) deps.store.write({ ...record, credentials });
          c.record = deps.store.read();
        });
        check(c);
        if (!c.record || controller.signal.aborted) throw new GogError('cancelled');
        const state = await sync(c, c.record, controller.signal);
        check(c);
        if (controller.signal.aborted) throw new GogError('cancelled');
        if (state.connection?.status !== 'ready' || state.source !== 'live' || !state.games.some(game => game.appId === gameId)) throw new GogError('invalid');
        const currentRecord = () => {
          check(c);
          if (released) throw new GogError('cancelled');
          const record = deps.store.read();
          if (!record || record.owner !== owner || record.sessionHash !== c.sessionHash || record.credentials.userId !== accountId) throw new GogError('session');
          return record;
        };
        return {
          credentials: currentRecord().credentials,
          assertCurrent: () => { currentRecord(); },
          async saveCredentials(credentials) {
            const record = currentRecord();
            if (credentials.userId !== accountId) throw new GogError('invalid');
            deps.store.write({ ...record, credentials });
          },
          release,
        };
      } catch (error) { release(); throw error; }
    },
    async resolveOwner() {
      const token = deps.getToken();
      if (!token) return null;
      const session = await deps.getSession().catch(() => null);
      if (deps.getToken() !== token) return null;
      if (session) return session.userId;
      const record = deps.store.read();
      return record?.sessionHash === hash(token) ? record.owner : null;
    },
    async readOfflineLease(owner, accountId) {
      const token = deps.getToken();
      if (!token) throw new GogError('session');
      const revision = epoch, sessionHash = hash(token);
      // The session lookup may need the network; offline, the stored record bound to this exact session is the evidence.
      const session = await deps.getSession().catch(() => null);
      if (deps.getToken() !== token || revision !== epoch) throw new GogError('session');
      const first = deps.store.read();
      const sessionOwner = session?.userId ?? (first?.sessionHash === sessionHash ? first.owner : null);
      if (sessionOwner !== owner) throw new GogError('session');
      let released = false;
      const currentRecord = () => {
        if (epoch !== revision || deps.getToken() !== token || released) throw new GogError('cancelled');
        const record = deps.store.read();
        if (!record || record.owner !== owner || record.sessionHash !== sessionHash || record.credentials.userId !== accountId) throw new GogError('session');
        return record;
      };
      const credentials = (() => { try { return currentRecord().credentials; } catch { throw new GogError('session'); } })();
      return {
        credentials,
        assertCurrent: () => { currentRecord(); },
        saveCredentials: async () => { throw new GogError('invalid'); },
        release: () => { released = true; },
      };
    },
    async getLibrary() {
      try { const c = await context(false); check(c); return c.record ? view(c.record) : empty(); }
      catch { return empty(); }
    },
    connect: () => run(async (signal) => {
      candidate = null;
      const c = await context(true);
      if (!deps.store.available()) throw new GogError('storage');
      const code = await deps.login(signal); check(c);
      const credentials = await deps.provider.exchange(code, signal); check(c);
      const profile = await deps.provider.profile(credentials, signal); check(c);
      const result = { id: randomUUID(), ...profile, expiresAt: new Date(now() + 5 * 60_000).toISOString() };
      candidate = { ...result, credentials, owner: c.owner, sessionHash: c.sessionHash, epoch };
      return result;
    }),
    confirm: (id, replace) => run(async (signal) => {
      const c = await context(true);
      const pending = candidate;
      if (typeof id !== 'string' || typeof replace !== 'boolean' || !pending || pending.id !== id || pending.epoch !== epoch || pending.owner !== c.owner || pending.sessionHash !== c.sessionHash || Date.parse(pending.expiresAt) <= now()) throw new GogError('cancelled');
      if (c.record && !replace) throw new GogError('invalid');
      const record: GogRecord = { owner: c.owner, sessionHash: c.sessionHash, credentials: pending.credentials, username: pending.username, games: [], lastSyncedAt: null, status: 'never' };
      check(c); deps.store.write(record); candidate = null; liveSync = null;
      c.revision = ++epoch; // Invalidate library/art reads from the previously connected account.
      return sync(c, record, signal);
    }),
    async cancel() { invalidate(); },
    refresh: () => run(async (signal) => {
      const c = await context(true);
      if (!c.record) throw new GogError('session');
      if (candidate) throw new GogError('busy');
      return sync(c, c.record, signal);
    }),
    async disconnect() { clear(); },
  };
}
