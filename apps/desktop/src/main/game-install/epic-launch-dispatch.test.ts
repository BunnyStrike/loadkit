// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { launchEpicInstalled, managedEpicOwner } from './epic-launch-dispatch';
import { createEpicLaunchLeases } from './epic-launch-leases';
import { launchManagedEpicGame } from './epic-launch';
import { GogError } from '../gog/provider';
import type { InstallJob } from './journal';

const APP = 'dc9d2e595d0e4650b35d659f90d41059';
const cloud = { baseline: () => null, synced: vi.fn(async () => {}), hold: vi.fn(async () => {}), uploadPending: () => false,
  markUploadPending: vi.fn(async () => {}), fingerprint: vi.fn(async () => ({ files: 0, fingerprint: '0:0:0' })) };
const job = { id: 'j', state: 'ready', launch: { kind: 'umu', args: ['x'], prefixPath: '/pfx' }, identity: { store: 'epic', gameId: APP, loadkitUserId: 'owner', storeAccountId: 'acct' } } as unknown as InstallJob;
function deps(over: { readyJob?: InstallJob; hasJob?: boolean; owner?: string | null } = {}) {
  const d = { owner: vi.fn(async () => over.owner === undefined ? 'owner' : over.owner),
    service: { readyJob: vi.fn((_a: string, _o?: string) => over.readyJob), hasJob: vi.fn((_a: string, _o?: string) => over.hasJob ?? false) },
    launchManaged: vi.fn(async () => ({ ok: true as const })), launchHeroic: vi.fn(async () => ({ ok: true })) };
  return d;
}
it('launches a ready managed job, with the owner resolved without a session', async () => {
  const d = deps({ readyJob: job, owner: 'owner-from-stored-account' });
  await launchEpicInstalled(APP, d);
  expect(d.service.readyJob).toHaveBeenCalledWith(APP, 'owner-from-stored-account');
  expect(d.launchManaged).toHaveBeenCalledWith(job); expect(d.launchHeroic).not.toHaveBeenCalled();
});
it('refuses a held, recovering or not-ready managed job and never opens heroic://', async () => {
  const d = deps({ hasJob: true });
  await expect(launchEpicInstalled(APP, d)).resolves.toEqual({ ok: false, reason: 'invalid-route' });
  expect(d.launchHeroic).not.toHaveBeenCalled(); expect(d.launchManaged).not.toHaveBeenCalled();
});
it('still opens heroic:// for a Heroic-only game, including when the owner cannot be resolved', async () => {
  for (const owner of ['owner', null]) {
    const d = deps({ owner });
    await launchEpicInstalled(APP, d);
    expect(d.launchHeroic).toHaveBeenCalledTimes(1); expect(d.launchManaged).not.toHaveBeenCalled();
  }
  const failing = deps(); failing.owner.mockRejectedValue(new Error('x'));
  await launchEpicInstalled(APP, failing); expect(failing.launchHeroic).toHaveBeenCalled();
});
it('launches a managed game offline (no session) with the offline lease and offline=true', async () => {
  const credentials = { accessToken: 'a', refreshToken: 'r', userId: 'acct', expiresAt: 1 };
  const lease = () => ({ credentials: { ...credentials }, assertCurrent: vi.fn(), saveCredentials: vi.fn(), release: vi.fn() });
  const local = { acquireInstallLease: vi.fn(async () => { throw new GogError('session'); }), readOfflineLease: vi.fn(async () => lease()),
    getLibrary: vi.fn(async () => ({ connection: { userId: 'acct', username: 'Player', status: 'error', lastSyncedAt: null }, games: [{ appId: APP, name: 'A' }] })) };
  const leases = createEpicLaunchLeases({ local: local as never, job, backend: async () => ({}) as never, hasSession: async () => false });
  const backend = { syncSaves: vi.fn(), launchParams: vi.fn(async () => ({ game_parameters: [], user_parameters: [], egl_parameters: [] })) };
  let finish!: () => void; const exited = new Promise<void>(r => { finish = r; });
  const runner = { launch: vi.fn(async () => ({ exited })) };
  const beforeSpawn = vi.fn(async () => () => {});
  const result = await launchManagedEpicGame(job, { runner: runner as never, backend: backend as never, lease: (_j, signal) => leases.lease(signal),
    savePath: leases.savePath, cloudSupported: leases.cloudSupported, online: () => leases.online(new AbortController().signal),
    quiesce: async () => {}, checkContent: async () => 'ok', cloud, beforeSpawn });
  expect(result).toEqual({ ok: true });
  expect(local.readOfflineLease).toHaveBeenCalledWith('owner', 'acct');
  expect(backend.launchParams).toHaveBeenCalledWith(APP, true, expect.anything());
  expect(backend.syncSaves).not.toHaveBeenCalled(); expect(leases.isOffline()).toBe(true);
  finish(); await new Promise(r => setTimeout(r, 10)); expect(backend.syncSaves).not.toHaveBeenCalled();
});
it('exiting a game with no cloud saves leaves the Epic lease free, so an immediate relaunch succeeds', async () => {
  let held = false;
  const lease = () => ({ credentials: { accessToken: 'a', refreshToken: 'r', userId: 'acct', expiresAt: 1 }, assertCurrent: vi.fn(), saveCredentials: vi.fn(),
    release: vi.fn(() => { held = false; }) });
  const local = { acquireInstallLease: vi.fn(async () => { if (held) throw new GogError('busy'); held = true; return lease(); }), readOfflineLease: vi.fn(),
    getLibrary: vi.fn(async () => ({ connection: { userId: 'acct', username: 'Player', status: 'ready', lastSyncedAt: null }, games: [{ appId: APP, name: 'A' }] })) };
  const backend = { syncSaves: vi.fn(), launchParams: vi.fn(async () => ({ game_parameters: [], user_parameters: [], egl_parameters: [] })),
    info: vi.fn(async () => ({ game: { cloud_saves_supported: false } })) };
  const launch = async () => {
    const leases = createEpicLaunchLeases({ local: local as never, job, backend: async () => backend as never, hasSession: async () => true });
    let finish!: () => void; const exited = new Promise<void>(r => { finish = r; });
    const result = await launchManagedEpicGame(job, { runner: { launch: vi.fn(async () => ({ exited })) } as never, backend: backend as never,
      lease: (_j, signal) => leases.lease(signal), savePath: leases.savePath, cloudSupported: leases.cloudSupported,
      online: () => leases.online(new AbortController().signal), quiesce: async () => {}, checkContent: async () => 'ok', cloud });
    return { result, finish };
  };
  const first = await launch();
  expect(first.result).toEqual({ ok: true });
  first.finish(); await new Promise(r => setTimeout(r, 20)); // afterExit probes, finds no cloud saves, returns
  expect(held).toBe(false);
  expect((await launch()).result).toEqual({ ok: true });
});

it('resolves the managed Epic owner from the session, else the stored account, so managed games stay listed offline', async () => {
  const resolveOwner = vi.fn(async () => 'stored-owner');
  expect(await managedEpicOwner({ getSession: async () => ({ userId: 'live' }), resolveOwner })).toBe('live');
  expect(resolveOwner).not.toHaveBeenCalled();
  expect(await managedEpicOwner({ getSession: async () => null, resolveOwner })).toBe('stored-owner');
  expect(await managedEpicOwner({ getSession: async () => { throw new Error('offline'); }, resolveOwner })).toBe('stored-owner');
  expect(await managedEpicOwner({ getSession: async () => null, resolveOwner: async () => { throw new Error('x'); } })).toBeUndefined();
});
