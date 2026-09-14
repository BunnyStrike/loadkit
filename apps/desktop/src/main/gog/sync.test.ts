// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createGogAccountService } from './account';
import { createGogSyncService, type GogCloudCache } from './sync';
import { GogCloudError, type GogSnapshot, type GogWrite } from './cloud';
import type { GogRecord } from './account-store';
function server() {
  let snapshot: GogSnapshot = { revision: null, connection: null, games: [], receivedAt: null };
  const cloud = {
    read: vi.fn(async () => structuredClone(snapshot)),
    write: vi.fn(async (_token: string, data: GogWrite) => {
      if (data.expectedRevision !== snapshot.revision) throw new GogCloudError('conflict');
      snapshot = {
        revision: randomUUID(),
        connection: {
          ...data.connection,
          generation:
            snapshot.connection?.userId === data.connection.userId
              ? snapshot.connection.generation
              : randomUUID(),
        },
        games: data.games,
        receivedAt: new Date().toISOString(),
      };
      return structuredClone(snapshot);
    }),
    disconnect: vi.fn(async (_token: string, revision: string | null) => {
      if (revision !== snapshot.revision) throw new GogCloudError('conflict');
      snapshot = {
        revision: randomUUID(),
        connection: null,
        games: [],
        receivedAt: new Date().toISOString(),
      };
      return snapshot;
    }),
  };
  return { cloud };
}
function device(s = server()) {
  let token: string | null = 'fixture-loadkit',
    record: GogRecord | null = null,
    cache: GogCloudCache | null = null;
  const store = {
    available: () => true,
    read: () => record,
    write: (r: GogRecord) => {
      record = structuredClone(r);
    },
    clear: () => {
      record = null;
    },
  };
  const provider = {
    exchange: vi.fn(async () => ({
      accessToken: 'secret-access',
      refreshToken: 'secret-refresh',
      userId: '7',
      expiresAt: Date.now() + 3600000,
    })),
    refresh: vi.fn(),
    profile: vi.fn(async () => ({ userId: '7', username: 'Fixture' })),
    library: vi.fn(async () => [{ appId: '123', name: 'Game' }]),
  };
  const session = {
    getToken: () => token,
    getSession: async () => (token ? { userId: 'user1' } : null),
  };
  const local = createGogAccountService({ ...session, store, provider, login: async () => 'code' });
  const deps = {
    ...session,
    local,
    store,
    cloud: s.cloud,
    readCache: () => cache,
    writeCache: (c: GogCloudCache) => {
      cache = structuredClone(c);
    },
    clearCache: () => {
      cache = null;
    },
  };
  return {
    service: createGogSyncService(deps),
    local,
    store,
    provider,
    deps,
    s,
    setToken: (t: string | null) => {
      token = t;
    },
  };
}
async function connect(d: ReturnType<typeof device>) {
  const candidate = await d.service.connect();
  return d.service.confirm(candidate.id, false);
}
it('saves sanitized metadata and shows it on a second device without transferring GOG credentials', async () => {
  const a = device();
  expect((await connect(a)).accountSync).toBe('saved');
  const b = device(a.s);
  const state = await b.service.getLibrary();
  expect(state).toMatchObject({
    source: 'cloud',
    authorizedOnDevice: false,
    games: [{ appId: '123', name: 'Game' }],
  });
  expect(b.provider.library).not.toHaveBeenCalled();
  expect(b.store.read()).toBeNull();
  expect(JSON.stringify(a.s.cloud.write.mock.calls)).not.toContain('secret-');
});
it('automatically saves an existing local connection when sync defaults on', async () => {
  const d = device();
  const c = await d.local.connect();
  await d.local.confirm(c.id, false);
  expect((await d.service.getLibrary()).accountSync).toBe('saved');
  expect(d.s.cloud.write).toHaveBeenCalledOnce();
});
it('keeps cloud games when removing local access or signing out, and isolates cached account data', async () => {
  const d = device();
  await connect(d);
  await d.service.disconnect();
  expect((await d.service.getLibrary()).games).toHaveLength(1);
  expect(d.store.read()).toBeNull();
  d.service.clear();
  d.setToken(null);
  expect((await d.service.getLibrary()).games).toEqual([]);
  expect(d.s.cloud.disconnect).not.toHaveBeenCalled();
  d.setToken('other-token');
  d.s.cloud.read.mockRejectedValue(new GogCloudError());
  expect((await d.service.getLibrary()).games).toEqual([]);
});
it('honors a global disconnect after restart and does not resurrect a previous generation', async () => {
  const a = device();
  await connect(a);
  const b = device(a.s);
  await b.service.getLibrary();
  await b.service.disconnectEverywhere();
  const restarted = createGogSyncService(a.deps);
  expect((await restarted.getLibrary()).connection).toBeNull();
  expect(a.store.read()).toBeNull();
  expect(a.s.cloud.write).toHaveBeenCalledTimes(1);
});
it('preserves the last complete cloud snapshot after a provider outage', async () => {
  const d = device();
  await connect(d);
  d.provider.library.mockRejectedValue(new Error('offline'));
  expect((await d.service.refresh()).connection?.status).toBe('error');
  expect(d.s.cloud.write).toHaveBeenCalledTimes(1);
});
it('does not report global disconnect success while offline', async () => {
  const d = device();
  await connect(d);
  d.s.cloud.read.mockRejectedValue(new GogCloudError());
  await expect(d.service.disconnectEverywhere()).rejects.toThrow();
  expect(d.store.read()).not.toBeNull();
});
it('invalidates pending cloud reads on Loadkit sign-out', async () => {
  const d = device();
  await connect(d);
  let resolve!: (v: GogSnapshot) => void;
  d.s.cloud.read.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const pending = d.service.refresh();
  await vi.waitFor(() => expect(resolve).toBeDefined());
  d.service.clear();
  d.setToken(null);
  resolve({ revision: null, connection: null, games: [], receivedAt: null });
  await expect(pending).rejects.toThrow();
  expect((await d.service.getLibrary()).games).toEqual([]);
});
it('uses the revision seen before a connect flow and never silently overwrites a concurrent disconnect', async () => {
  const d = device();
  const c = await d.service.connect();
  await d.s.cloud.disconnect('other-device', null);
  await expect(d.service.confirm(c.id, false)).rejects.toMatchObject({ code: 'conflict' });
  expect(d.store.read()?.cloudGeneration).toBeUndefined();
});
it('automatically refreshes stale authorized libraries once and applies a retry cooldown', async () => {
  const d = device();
  await connect(d);
  d.store.write({ ...d.store.read()!, lastSyncedAt: new Date(0).toISOString() });
  d.provider.library.mockRejectedValue(new Error('offline'));
  const restarted = createGogSyncService(d.deps);
  await restarted.getLibrary();
  await restarted.getLibrary();
  expect(d.provider.library).toHaveBeenCalledTimes(2);
});
it('does not expose locally stored credentials through cache or renderer state', async () => {
  const d = device();
  await connect(d);
  expect(JSON.stringify(d.deps.readCache())).not.toContain('secret-');
  expect(JSON.stringify(await d.service.getLibrary())).not.toContain('secret-');
  expect(d.store.read()?.sessionHash).toBe(
    createHash('sha256').update('fixture-loadkit').digest('hex'),
  );
});
it('keeps connecting and refreshing locally when account sync is not deployed or is down', async () => {
  const d = device();
  d.s.cloud.read.mockRejectedValue(new GogCloudError());
  expect((await connect(d)).accountSync).toBe('offline');
  expect((await d.service.refresh()).games).toHaveLength(1);
  expect(d.s.cloud.write).not.toHaveBeenCalled();
});
it('does not fall back to local mutations when Loadkit authentication is rejected', async () => {
  const d = device();
  d.s.cloud.read.mockRejectedValue(new GogCloudError('session'));
  await expect(d.service.connect()).rejects.toMatchObject({ code: 'session' });
  expect(d.provider.exchange).not.toHaveBeenCalled();
});
it('rejects an in-flight upload after another device disconnects and preserves the tombstone', async () => {
  const a = device();
  await connect(a);
  const b = device(a.s);
  let resolve!: (games: { appId: string; name: string }[]) => void;
  a.provider.library.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const pending = a.service.refresh();
  await vi.waitFor(() => expect(resolve).toBeDefined());
  await b.service.disconnectEverywhere();
  resolve([{ appId: '456', name: 'New' }]);
  await expect(pending).rejects.toMatchObject({ code: 'conflict' });
  expect((await b.service.getLibrary()).connection).toBeNull();
});
it('a fresh authorization on a second device preserves the first device generation', async () => {
  const a = device();
  await connect(a);
  const generation = a.store.read()?.cloudGeneration;
  const b = device(a.s);
  await b.service.getLibrary();
  const candidate = await b.service.connect();
  await b.service.confirm(candidate.id, true);
  expect(b.store.read()?.cloudGeneration).toBe(generation);
  expect((await a.service.refresh()).authorizedOnDevice).toBe(true);
});
it('retains a legacy local library during a Loadkit session endpoint outage', async () => {
  const d = device();
  const c = await d.local.connect();
  await d.local.confirm(c.id, false);
  const offline = createGogSyncService({ ...d.deps, getSession: async () => null });
  d.s.cloud.read.mockRejectedValue(new GogCloudError());
  expect((await offline.getLibrary()).games).toHaveLength(1);
  await expect(offline.connect()).rejects.toMatchObject({ code: 'session' });
});
it('offers a save retry if a local authorization succeeded but the cloud upload failed', async () => {
  const a = device();
  await connect(a);
  const b = device(a.s);
  await b.service.getLibrary();
  const c = await b.service.connect();
  a.s.cloud.write.mockRejectedValueOnce(new GogCloudError());
  await expect(b.service.confirm(c.id, true)).rejects.toThrow();
  expect(await b.service.getLibrary()).toMatchObject({
    authorizedOnDevice: false,
    canSaveToAccount: true,
  });
  expect((await b.service.save()).authorizedOnDevice).toBe(true);
});
it('shares an in-flight account read so a second screen does not get stuck showing an empty library', async () => {
  const a = device();
  await connect(a);
  const saved = await a.s.cloud.read();
  const b = device(a.s);
  let resolve!: (s: GogSnapshot) => void;
  a.s.cloud.read.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const first = b.service.getLibrary();
  await vi.waitFor(() => expect(resolve).toBeDefined());
  const second = b.service.getLibrary();
  await new Promise((resolve) => setImmediate(resolve));
  resolve(saved);
  const states = await Promise.all([first, second]);
  expect(states.every((s) => s.source === 'cloud' && s.games.length === 1)).toBe(true);
});
it('allows a new Loadkit session to read while an old session request is still finishing', async () => {
  const a = device();
  await connect(a);
  const saved = await a.s.cloud.read();
  const b = device(a.s);
  let resolve!: (s: GogSnapshot) => void;
  a.s.cloud.read.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const old = b.service.getLibrary();
  await vi.waitFor(() => expect(resolve).toBeDefined());
  b.service.clear();
  b.setToken('new-session');
  const next = b.service.getLibrary();
  const state = await Promise.race([
    next,
    new Promise<null>((r) => setTimeout(() => r(null), 100)),
  ]);
  resolve(saved);
  await old;
  expect(state?.games).toHaveLength(1);
});
it('still displays the server library if the optional disk cache cannot be written', async () => {
  const a = device();
  await connect(a);
  const b = device(a.s);
  const service = createGogSyncService({
    ...b.deps,
    writeCache: () => {
      throw new Error('disk unavailable');
    },
  });
  expect(await service.getLibrary()).toMatchObject({
    accountSync: 'saved',
    source: 'cloud',
    games: [{ appId: '123', name: 'Game' }],
  });
});

it('pauses an existing local account and resumes automatic save without reconnecting', async () => {
  const d = device();
  let enabled = false;
  const service = createGogSyncService({ ...d.deps, syncEnabled: async () => enabled });
  const candidate = await d.local.connect();
  await d.local.confirm(candidate.id, false);
  expect((await service.getLibrary()).accountSync).toBe('local');
  await service.save();
  expect(d.s.cloud.write).not.toHaveBeenCalled();
  enabled = true;
  expect((await service.getLibrary()).accountSync).toBe('saved');
  expect(d.s.cloud.write).toHaveBeenCalledOnce();
});
it('pauses refresh while retaining a saved library and local authorization', async () => {
  const d = device();
  await connect(d);
  d.s.cloud.write.mockClear(); d.provider.library.mockClear();
  const service = createGogSyncService({ ...d.deps, syncEnabled: async () => false });
  expect((await service.refresh()).games).toHaveLength(1);
  expect(d.provider.library).not.toHaveBeenCalled();
  expect(d.s.cloud.write).not.toHaveBeenCalled();
  expect(d.store.read()).not.toBeNull();
});
it('does not upload if sync is paused during a provider refresh', async () => {
  const d = device();
  await connect(d);
  let enabled = true;
  const service = createGogSyncService({ ...d.deps, syncEnabled: async () => enabled });
  d.s.cloud.write.mockClear();
  d.provider.library.mockImplementation(async () => { enabled = false; return [{ appId: '456', name: 'New' }]; });
  await service.refresh();
  expect(d.s.cloud.write).not.toHaveBeenCalled();
});

it('explicit refresh recovers a never-saved connection after first import fails', async () => {
  const d = device();
  d.provider.library.mockRejectedValueOnce(new Error('offline'));
  await expect(connect(d)).rejects.toThrow();
  const state = await d.service.refresh();
  expect(d.provider.library).toHaveBeenCalledTimes(2);
  expect(state.games).toHaveLength(1);
  expect(state.accountSync).toBe('saved');
});
