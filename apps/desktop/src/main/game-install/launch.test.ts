// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { launchManagedGogGame } from './launch';
import type { InstallJob } from './journal';
it('fails closed without a configured trusted runner service', async () => {
  const spawn = vi.fn();
  const job = { state: 'ready', launch: { kind: 'umu', runnerSha256: 'forged' } } as InstallJob;
  await expect(launchManagedGogGame(job, { spawn })).resolves.toEqual({ ok: false, reason: 'invalid-route' });
  expect(spawn).not.toHaveBeenCalled();
});
it('delegates launch lifetime and authorization to the configured service', async () => {
  const launch = vi.fn(async () => ({ exited: Promise.resolve() })), beforeSpawn = vi.fn();
  const job = { state: 'ready', launch: { kind: 'native' } } as InstallJob;
  await expect(launchManagedGogGame(job, { runnerService: { launch }, beforeSpawn })).resolves.toEqual({ ok: true });
  expect(launch).toHaveBeenCalledWith(job, undefined, beforeSpawn);
});
it('refuses recovery-held games and returns safe failures', async () => {
  const launch = vi.fn(async () => { throw new Error('token=secret'); });
  const job = { state: 'ready', launch: { kind: 'native' } } as InstallJob;
  await expect(launchManagedGogGame({ ...job, recovery: { code: 'invalid-selection', message: 'recover' } }, { runnerService: { launch } })).resolves.toEqual({ ok: false, reason: 'invalid-route' });
  expect(launch).not.toHaveBeenCalled();
  await expect(launchManagedGogGame(job, { runnerService: { launch } })).resolves.toEqual({ ok: false, reason: 'open-failed' });
});
it('passes the effective profile to the runner and records the run', async () => {
  const launch = vi.fn(async () => ({ exited: Promise.resolve() }));
  const profile = { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] };
  const recordRun = vi.fn(async () => {});
  const job = { state: 'ready', launch: { kind: 'native' }, selection: { releaseId: 'unknown-release' } } as unknown as InstallJob;
  await expect(launchManagedGogGame(job, { runnerService: { launch }, profile: async () => profile, recordRun })).resolves.toEqual({ ok: true });
  expect(launch).toHaveBeenCalledWith(job, undefined, undefined, undefined, profile);
  expect(recordRun).toHaveBeenCalledWith(job, { runner: 'unknown-release', order: 0 });
});
it('launches with no settings and community fixes off when the lookup fails, and a recordRun failure never fails the launch', async () => {
  const launch = vi.fn(async () => ({ exited: Promise.resolve() }));
  const job = { state: 'ready', launch: { kind: 'native' }, selection: { releaseId: 'r' } } as unknown as InstallJob;
  await expect(launchManagedGogGame(job, { runnerService: { launch },
    profile: async () => { throw new Error('boom'); }, recordRun: async () => { throw new Error('boom'); } })).resolves.toEqual({ ok: true });
  expect(launch).toHaveBeenCalledWith(job, undefined, undefined, undefined, expect.objectContaining({ runner: null, env: {}, addArgs: [], removeArgs: [], toggles: { 'community-fixes': expect.objectContaining({ value: false }) } }));
});
it('reports only codes when the profile lookup or recordRun fails', async () => {
  const launch = vi.fn(async () => ({ exited: Promise.resolve() }));
  const diagnostic = vi.fn();
  const job = { state: 'ready', launch: { kind: 'native' }, selection: { releaseId: 'r' } } as unknown as InstallJob;
  await launchManagedGogGame(job, { runnerService: { launch }, diagnostic,
    profile: async () => { throw new Error('PROFILE-SECRET'); }, recordRun: async () => { throw new Error('RECORD-SECRET'); } });
  expect(diagnostic.mock.calls).toEqual([[{ event: 'launch', code: 'profile-unavailable' }], [{ event: 'launch', code: 'record-run-failed' }]]);
});
it('launches and records the journal copy of the job after the profile may have switched the runner', async () => {
  const launch = vi.fn(async () => ({ exited: Promise.resolve() }));
  const recordRun = vi.fn(async () => {});
  const stale = { id: 'a', state: 'ready', launch: { kind: 'native' }, selection: { releaseId: 'old' } } as unknown as InstallJob;
  const fresh = { ...stale, selection: { releaseId: 'new' } } as unknown as InstallJob;
  const profile = { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] };
  await launchManagedGogGame(stale, { runnerService: { launch }, profile: async () => profile, refresh: () => fresh, recordRun });
  expect(launch).toHaveBeenCalledWith(fresh, undefined, undefined, undefined, profile);
  expect(recordRun).toHaveBeenCalledWith(fresh, { runner: 'new', order: 0 });
});
it('a launch blocked by a failed Proton build switch spawns nothing and carries the fixed reason', async () => {
  const { LaunchBlockedError } = await import('../launch-profile/launch-blocked');
  const launch = vi.fn(async () => ({ exited: Promise.resolve() }));
  const job = { state: 'ready', launch: { kind: 'native' }, selection: { releaseId: 'r' } } as unknown as InstallJob;
  const diagnostic = vi.fn();
  await expect(launchManagedGogGame(job, { runnerService: { launch }, diagnostic, profile: async () => { throw new LaunchBlockedError('Switching Proton builds was cancelled.'); } }))
    .resolves.toEqual({ ok: false, reason: 'open-failed', notice: 'Switching Proton builds was cancelled.' });
  expect(launch).not.toHaveBeenCalled();
  expect(diagnostic.mock.calls).toEqual([[{ event: 'launch', code: 'runner-switch-blocked' }]]);
});
it('hands the launch preparation notice to the result of a launch that went ahead', async () => {
  const launch = vi.fn(async () => ({ exited: Promise.resolve() }));
  const job = { state: 'ready', launch: { kind: 'native' }, selection: { releaseId: 'r' } } as unknown as InstallJob;
  await expect(launchManagedGogGame(job, { runnerService: { launch }, launchNotice: () => "X isn't available; using Y." }))
    .resolves.toEqual({ ok: true, notice: "X isn't available; using Y." });
  await expect(launchManagedGogGame(job, { runnerService: { launch }, launchNotice: () => { throw new Error('boom'); } })).resolves.toEqual({ ok: true });
});
