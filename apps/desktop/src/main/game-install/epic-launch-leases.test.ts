// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createEpicLaunchLeases } from './epic-launch-leases';
import { GogError } from '../gog/provider';
import type { InstallJob } from './journal';

const job = { launch: { kind: 'umu', prefixPath: '/pfx' }, identity: { loadkitUserId: 'owner', storeAccountId: 'acct', gameId: 'app' } } as InstallJob;
const signal = new AbortController().signal;
const session = { on: true };
function setup(status: 'ready' | 'error' | 'expired' = 'ready') {
  const credentials = { accessToken: 'a', refreshToken: 'r', userId: 'acct', expiresAt: 1 };
  const inner = () => ({ credentials: { ...credentials }, assertCurrent: vi.fn(), saveCredentials: vi.fn(async () => {}), release: vi.fn() });
  const local = { acquireInstallLease: vi.fn(async () => inner()), readOfflineLease: vi.fn(async () => inner()),
    getLibrary: vi.fn(async () => ({ connection: { userId: 'acct', username: 'Player', status, lastSyncedAt: null }, games: [{ appId: 'app', name: 'App' }] })) };
  const info = vi.fn(async () => ({ game: { cloud_saves_supported: true, cloud_save_folder: '{AppData}/Save' } }));
  session.on = true;
  return { local, info, leases: createEpicLaunchLeases({ local: local as never, job, backend: async () => ({ info }) as never, hasSession: async () => session.on, probeHoldMs: 20 }), session };
}
it('is online when the normal lease works, probing and releasing it, then leases with the account display name', async () => {
  const { local, leases } = setup();
  expect(await leases.online(signal)).toBe(true);
  const probe = await local.acquireInstallLease.mock.results[0].value;
  expect(probe.release).not.toHaveBeenCalled(); // handed to the first lease() instead
  const lease = await leases.lease(signal);
  expect(local.acquireInstallLease).toHaveBeenCalledTimes(1);
  expect(lease.displayName).toBe('Player'); expect(local.readOfflineLease).not.toHaveBeenCalled();
  lease.release();
});
it('falls back to the offline lease when Epic is unreachable', async () => {
  for (const failure of [new GogError('unavailable'), new GogError('invalid')]) {
    const { local, leases } = setup('error');
    local.acquireInstallLease.mockRejectedValue(failure);
    expect(await leases.online(signal)).toBe(false); expect(leases.isOffline()).toBe(true);
    const lease = await leases.lease(signal);
    expect(local.readOfflineLease).toHaveBeenCalledWith('owner', 'acct'); expect(lease.displayName).toBe('Player');
  }
});
it('does not go offline for session loss, a busy lease, an expired login or an unowned game', async () => {
  for (const [code, status] of [['session', 'error'], ['busy', 'error'], ['expired', 'error'], ['invalid', 'expired'], ['invalid', 'ready']] as const) {
    const { local, leases } = setup(status);
    local.acquireInstallLease.mockRejectedValue(new GogError(code));
    await expect(leases.online(signal)).rejects.toMatchObject({ code });
    expect(leases.isOffline()).toBe(false); expect(local.readOfflineLease).not.toHaveBeenCalled();
  }
  const { local, leases } = setup('error');
  local.acquireInstallLease.mockRejectedValue(new GogError('invalid'));
  local.getLibrary.mockResolvedValue({ connection: { userId: 'acct', username: 'P', status: 'error', lastSyncedAt: null }, games: [] } as never);
  await expect(leases.online(signal)).rejects.toMatchObject({ code: 'invalid' });
});
it('returns to online on a later probe and refuses to lease without a known display name', async () => {
  const { local, leases } = setup('error');
  local.acquireInstallLease.mockRejectedValueOnce(new GogError('unavailable'));
  expect(await leases.online(signal)).toBe(false);
  expect(await leases.online(signal)).toBe(true); expect(leases.isOffline()).toBe(false);
  local.getLibrary.mockResolvedValue({ connection: null, games: [] } as never);
  await expect(leases.lease(signal)).rejects.toMatchObject({ code: 'session' });
});
it('reads cloud-save facts once under the lease, and fails the launch (releasing it) when they cannot be read', async () => {
  const { leases, info } = setup();
  await leases.online(signal);
  const lease = await leases.lease(signal);
  expect(info).toHaveBeenCalledWith('app', expect.objectContaining({ lease }));
  await expect(leases.cloudSupported()).resolves.toBe(true);
  expect(leases.savePath(job)).toContain('/pfx/drive_c/users/steamuser/');
  lease.release();
  const failing = setup(); failing.info.mockRejectedValue(new Error('boom'));
  await failing.leases.online(signal);
  await expect(failing.leases.lease(signal)).rejects.toThrow('boom');
  expect((await failing.local.acquireInstallLease.mock.results[0].value).release).toHaveBeenCalled();
});
it('releases an unclaimed pre-launch probe after the hold', async () => {
  const { local, leases } = setup();
  await leases.online(signal);
  const first = await local.acquireInstallLease.mock.results[0].value;
  await vi.waitFor(() => expect(first.release).toHaveBeenCalledTimes(1)); // safety timer
  leases.dispose();
});
it('goes offline when there is no Loadkit session at all, but a session error with a live session still fails', async () => {
  const gone = setup(); gone.local.acquireInstallLease.mockRejectedValue(new GogError('session')); session.on = false;
  expect(await gone.leases.online(signal)).toBe(false); expect(gone.leases.isOffline()).toBe(true);
  const live = setup(); live.local.acquireInstallLease.mockRejectedValue(new GogError('session'));
  await expect(live.leases.online(signal)).rejects.toMatchObject({ code: 'session' });
});
it('only the first (pre-launch) probe is handed to lease(); later probes release at once', async () => {
  const { local, leases } = setup();
  await leases.online(signal); await leases.lease(signal);
  await leases.online(signal); // after the game exits
  const later = await local.acquireInstallLease.mock.results[1].value;
  expect(later.release).toHaveBeenCalledTimes(1);
});
