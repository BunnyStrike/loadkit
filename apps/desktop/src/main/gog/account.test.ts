// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createGogAccountService } from './account';
import type { GogRecord } from './account-store';
import { GogError } from './provider';
const credentials = { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', userId: '7', expiresAt: 100000 };
function deferred<T>() { let resolve!: (v:T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { resolve, promise }; }
function setup() {
  let token: string | null = 'loadkit-token';
  let record: GogRecord | null = null;
  const store = { available: () => true, read: () => record, write: (r: GogRecord) => { record = structuredClone(r); }, clear: () => { record = null; } };
  const provider = { exchange: vi.fn(async () => credentials), refresh: vi.fn(async () => ({ ...credentials, expiresAt: 200000, refreshToken: 'rotated' })), profile: vi.fn(async () => ({ userId: '7', username: 'Fixture' })), library: vi.fn(async () => [{ appId: '123', name: 'Game' }]) };
  const login = vi.fn(async () => 'fixture-code');
  const getSession = vi.fn(async () => token ? { userId: 'user1' } : null);
  const deps = { getToken: () => token, getSession, store, provider, login, now: () => 1000 };
  const service = createGogAccountService(deps);
  return { service, store, provider, login, getSession, deps, setToken: (t: string | null) => { token = t; } };
}
async function connect(s: ReturnType<typeof setup>) { const attempt = await s.service.connect(); return s.service.confirm(attempt.id, false); }
it('keeps candidate credentials in memory until explicit confirmation', async () => {
  const s = setup();
  const attempt = await s.service.connect();
  expect(attempt).toMatchObject({ userId: '7', username: 'Fixture' });
  expect(JSON.stringify(attempt)).not.toContain('fixture-access');
  expect(s.store.read()).toBeNull();
  const state = await s.service.confirm(attempt.id, false);
  expect(state.games).toEqual([{ appId: '123', name: 'Game' }]);
  expect(JSON.stringify(state)).not.toContain('fixture-refresh');
  expect(state.source).toBe('live');
  expect((await createGogAccountService(s.deps).getLibrary()).source).toBe('cache');
});
it('requires a current Loadkit session and secure storage', async () => {
  const s = setup(); s.setToken(null);
  await expect(s.service.connect()).rejects.toMatchObject({ code: 'session' });
  s.setToken('token'); s.getSession.mockResolvedValue(null);
  await expect(s.service.connect()).rejects.toMatchObject({ code: 'session' });
  expect(s.login).not.toHaveBeenCalled();
});
it('requires explicit replacement and leaves existing library on cancel', async () => {
  const s = setup(); await connect(s);
  const attempt = await s.service.connect();
  await expect(s.service.confirm(attempt.id, false)).rejects.toThrow();
  await s.service.cancel();
  expect((await s.service.getLibrary()).games).toHaveLength(1);
});
it('refresh failures preserve the last successful list and label it stale', async () => {
  const s = setup(); await connect(s);
  s.provider.library.mockRejectedValue(new GogError());
  const state = await s.service.refresh();
  expect(state).toMatchObject({ source: 'cache', connection: { status: 'error' }, games: [{ appId: '123', name: 'Game' }] });
});
it('refresh rotates expired credentials before listing and marks rejected tokens expired', async () => {
  const s = setup(); await connect(s);
  s.store.write({ ...s.store.read()!, credentials: { ...credentials, expiresAt: 1 } });
  await s.service.refresh();
  expect(s.store.read()?.credentials.refreshToken).toBe('rotated');
  s.provider.library.mockRejectedValue(new GogError('expired'));
  expect((await s.service.refresh()).connection?.status).toBe('expired');
});
it('disconnect invalidates an in-flight refresh and cannot restore cached games', async () => {
  const s = setup(); await connect(s);
  const pending = deferred<{ appId: string; name: string }[]>();
  s.provider.library.mockReturnValue(pending.promise);
  const refreshing = s.service.refresh();
  await vi.waitFor(() => expect(s.provider.library).toHaveBeenCalledTimes(2));
  await s.service.disconnect();
  pending.resolve([{ appId: '456', name: 'Late' }]);
  await expect(refreshing).rejects.toThrow();
  expect(s.store.read()).toBeNull();
  expect((await s.service.getLibrary()).games).toEqual([]);
});
it('cancel prevents a late login exchange from creating a confirmation candidate', async () => {
  const s = setup(); const pending = deferred<string>(); s.login.mockReturnValue(pending.promise);
  const connecting = s.service.connect();
  await vi.waitFor(() => expect(s.login).toHaveBeenCalled());
  await s.service.cancel(); pending.resolve('late-code');
  await expect(connecting).rejects.toThrow();
  expect(s.store.read()).toBeNull();
});
it('account changes hide old data even without an explicit clear call', async () => {
  const s = setup(); await connect(s); s.setToken('different-token');
  expect((await s.service.getLibrary()).games).toEqual([]);
});
it('invalidates an outstanding candidate at sign-out', async () => {
  const s = setup(); const candidate = await s.service.connect();
  s.service.clear(); s.setToken(null);
  await expect(s.service.confirm(candidate.id, false)).rejects.toThrow();
  expect(s.store.read()).toBeNull();
});
it('refuses overlapping operations and expires unconfirmed candidates', async () => {
  const s = setup(); const pending = deferred<string>(); s.login.mockReturnValue(pending.promise);
  const connecting = s.service.connect();
  await expect(s.service.connect()).rejects.toMatchObject({ code: 'busy' });
  pending.resolve('code'); const attempt = await connecting;
  s.deps.now = () => 999999;
  // service observes its clock through the supplied dependency function
  const restarted = createGogAccountService(s.deps);
  await expect(restarted.confirm(attempt.id, false)).rejects.toThrow();
});
it('changes the library generation when a confirmed account replaces another', async () => {
  const s = setup(); await connect(s);
  const before = s.service.getEpoch();
  const candidate = await s.service.connect();
  await s.service.confirm(candidate.id, true);
  expect(s.service.getEpoch()).toBeGreaterThan(before);
});
it('refuses confirmation after the five-minute candidate lifetime', async () => {
  const s = setup(); const candidate = await s.service.connect();
  s.deps.now = () => 400000;
  await expect(s.service.confirm(candidate.id, false)).rejects.toMatchObject({ code: 'cancelled' });
  expect(s.store.read()).toBeNull();
});
it('leases credentials only for the current owner/account and freshly owned game', async () => {
  const s = setup(); await connect(s);
  await expect(s.service.acquireInstallLease('other', '7', '123', new AbortController().signal)).rejects.toMatchObject({ code: 'session' });
  await expect(s.service.acquireInstallLease('user1', 'different', '123', new AbortController().signal)).rejects.toMatchObject({ code: 'session' });
  await expect(s.service.acquireInstallLease('user1', '7', 'unowned', new AbortController().signal)).rejects.toMatchObject({ code: 'invalid' });
  const lease = await s.service.acquireInstallLease('user1', '7', '123', new AbortController().signal);
  await expect(s.service.refresh()).rejects.toMatchObject({ code: 'busy' });
  await lease.saveCredentials({ ...credentials, refreshToken: 'download-rotation' });
  expect(s.store.read()?.credentials.refreshToken).toBe('download-rotation');
  lease.release();
  expect(() => lease.assertCurrent()).toThrow();
  await expect(s.service.refresh()).resolves.toMatchObject({ source: 'live' });
});
it('a disconnected lease cannot restore credentials or continue another account installation', async () => {
  const s = setup(); await connect(s);
  const lease = await s.service.acquireInstallLease('user1', '7', '123', new AbortController().signal);
  await s.service.disconnect();
  expect(() => lease.assertCurrent()).toThrow();
  await expect(lease.saveCredentials(credentials)).rejects.toThrow();
  expect(s.store.read()).toBeNull();
  lease.release();
});
it('recovers crash-rotated credentials before refreshing live ownership', async () => {
  const s = setup(); await connect(s);
  s.store.write({ ...s.store.read()!, credentials: { ...credentials, expiresAt: 1 } });
  const lease = await s.service.acquireInstallLease('user1', '7', '123', new AbortController().signal,
    async save => save({ ...credentials, refreshToken: 'crash-rotation', expiresAt: 1 }));
  expect(s.provider.refresh).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: 'crash-rotation' }), expect.any(AbortSignal));
  lease.release();
});
it('reads an offline lease from the stored record without network, refresh or the busy slot', async () => {
  const s = setup(); await connect(s);
  s.store.write({ ...s.store.read()!, credentials: { ...credentials, expiresAt: 1 }, status: 'error' });
  s.provider.refresh.mockClear(); s.provider.library.mockClear();
  s.getSession.mockRejectedValue(new Error('offline'));
  const lease = await s.service.readOfflineLease('user1', '7');
  expect(lease.credentials).toMatchObject({ userId: '7', refreshToken: 'fixture-refresh' });
  expect(s.provider.refresh).not.toHaveBeenCalled(); expect(s.provider.library).not.toHaveBeenCalled();
  lease.assertCurrent();
  await expect(lease.saveCredentials(credentials)).rejects.toThrow();
  expect(s.store.read()?.credentials.refreshToken).toBe('fixture-refresh');
  s.getSession.mockResolvedValue({ userId: 'user1' });
  await expect(s.service.refresh()).resolves.toBeDefined(); // the offline lease holds no busy slot
  lease.release();
  expect(() => lease.assertCurrent()).toThrow();
});
it('refuses an offline lease for another owner, account, session or after disconnect', async () => {
  const s = setup(); await connect(s);
  await expect(s.service.readOfflineLease('other', '7')).rejects.toMatchObject({ code: 'session' });
  await expect(s.service.readOfflineLease('user1', 'different')).rejects.toMatchObject({ code: 'session' });
  s.setToken('another-session');
  await expect(s.service.readOfflineLease('user1', '7')).rejects.toMatchObject({ code: 'session' });
  s.setToken('loadkit-token');
  const lease = await s.service.readOfflineLease('user1', '7');
  await s.service.disconnect();
  expect(() => lease.assertCurrent()).toThrow();
  await expect(s.service.readOfflineLease('user1', '7')).rejects.toMatchObject({ code: 'session' });
  s.setToken(null);
  await expect(s.service.readOfflineLease('user1', '7')).rejects.toMatchObject({ code: 'session' });
});
it('resolves the owner from the live session, else from the stored record bound to this session, else null', async () => {
  const s = setup(); await connect(s);
  expect(await s.service.resolveOwner()).toBe('user1');
  s.getSession.mockRejectedValue(new Error('offline'));
  expect(await s.service.resolveOwner()).toBe('user1');
  s.setToken('different-session');
  expect(await s.service.resolveOwner()).toBeNull();
  s.setToken(null);
  expect(await s.service.resolveOwner()).toBeNull();
});

it('recovers a crash-left login without network, but never over a newer saved one or another account', async () => {
  const s = setup(); await connect(s);
  s.getSession.mockClear(); s.provider.refresh.mockClear();
  await s.service.recoverLogins(async (accountId, save) => {
    expect(accountId).toBe('7');
    await save({ ...credentials, refreshToken: 'crash-rotation', expiresAt: credentials.expiresAt + 5000 });
    await save({ ...credentials, refreshToken: 'used-long-ago' });
    await expect(save({ ...credentials, userId: 'other', expiresAt: 900000 })).rejects.toMatchObject({ code: 'session' });
  });
  expect(s.store.read()?.credentials.refreshToken).toBe('crash-rotation');
  expect(s.getSession).not.toHaveBeenCalled(); expect(s.provider.refresh).not.toHaveBeenCalled();
  s.setToken(null);
  await s.service.recoverLogins(async accountId => { expect(accountId).toBeNull(); });
});

it('touches no crash-left login while secure storage is unavailable', async () => {
  const s = setup(); await connect(s);
  s.store.available = () => false;
  const recover = vi.fn(async () => {});
  await expect(s.service.recoverLogins(recover)).rejects.toMatchObject({ code: 'storage' });
  expect(recover).not.toHaveBeenCalled();
  s.store.available = () => true;
  await s.service.recoverLogins(recover);
  expect(recover).toHaveBeenCalledWith('7', expect.any(Function));
});
