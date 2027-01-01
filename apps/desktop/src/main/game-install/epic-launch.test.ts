import { describe, expect, it, vi } from 'vitest';
import { launchManagedEpicGame } from './epic-launch';

import { GogError } from '../gog/provider';

const job = { id: 'j', state: 'ready', launch: { kind: 'umu', args: ['x'] }, identity: { store: 'epic', gameId: 'dc9d2e595d0e4650b35d659f90d41059', origin: 'download' } } as never;
const adoptedJob = { id: 'j', state: 'ready', launch: { kind: 'umu', args: ['x'] }, identity: { store: 'epic', gameId: 'dc9d2e595d0e4650b35d659f90d41059', origin: 'adopted' } } as never;
function deps(online = true) {
  const net = { online };
  // What Legendary's report says, and this device's saves now versus the remembered baseline.
  const saves = { report: 'remote-newer' as string, local: '1:3:1000', files: 1, baseline: '1:3:1000' as string | null, pending: false };
  const order: string[] = [];
  let finish!: () => void;
  const exited = new Promise<void>(r => { finish = r; });
  const backend = {
    syncSaves: vi.fn(async (_a: string, _p: string, mode: string) => { order.push(`sync:${mode}`); return (mode === 'report' ? saves.report : 'same') as never; }),
    launchParams: vi.fn(async () => { order.push('params'); return { game_parameters: ['-dx12'], user_parameters: [], egl_parameters: ['-AUTH_PASSWORD=SECRET', '-EpicPortal'],
      game_executable: 'AlanWake2.exe', game_directory: '/g', launch_command: ['wine'], working_directory: '/g', environment: {}, pre_launch_command: '', pre_launch_wait: false }; }),
  };
  const runner = { launch: vi.fn(async (_j: unknown, _s: unknown, _b: unknown, extra: string[], _profile?: unknown) => { order.push(`spawn:${extra.join(' ')}`); return { exited }; }) };
  const release = vi.fn(() => { order.push('release'); });
  const diagnostics: unknown[] = [];
  const quiesce = vi.fn(async () => { order.push('quiesce'); });
  const checkContent = vi.fn(async () => { order.push('check'); return 'ok' as 'ok' | 'changed'; });
  const cloud = {
    baseline: vi.fn(() => saves.baseline),
    synced: vi.fn(async (_j: unknown, _p: string, kind: string) => { order.push(`synced:${kind}`); saves.baseline = saves.local; if (kind === 'upload') saves.pending = false; }),
    hold: vi.fn(async () => { order.push('hold'); }),
    uploadPending: vi.fn(() => saves.pending),
    markUploadPending: vi.fn(async () => { saves.pending = true; }),
    fingerprint: vi.fn(async () => ({ files: saves.files, fingerprint: saves.local })),
  };
  const d = { runner, backend, online: async () => net.online, quiesce, checkContent, cloud,
    lease: async () => { order.push('lease'); return { credentials: {} as never, displayName: 'P', saveCredentials: async () => {}, release }; },
    savePath: () => '/pfx/save', cloudSupported: async () => true, diagnostic: (e: unknown) => diagnostics.push(e) };
  return { net, order, finish, backend, runner, release, diagnostics, quiesce, checkContent, d, saves, cloud };
}

describe('launchManagedEpicGame', () => {
  it('syncs down, passes auth args only to the spawn, releases the session while playing, syncs up after exit', async () => {
    const t = deps();
    const before = JSON.stringify(job);
    const result = launchManagedEpicGame(job, t.d as never);
    await vi.waitFor(() => expect(t.order).toContain('spawn:-dx12 -AUTH_PASSWORD=SECRET -EpicPortal'));
    expect(t.order.slice(0, 9)).toEqual(['quiesce', 'check', 'lease', 'sync:report', 'sync:download', 'synced:download', 'params', 'spawn:-dx12 -AUTH_PASSWORD=SECRET -EpicPortal', 'release']);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    await vi.waitFor(() => expect(t.order).toContain('sync:upload'));
    await vi.waitFor(() => expect(t.release).toHaveBeenCalledTimes(2));
    expect(t.runner.launch.mock.calls[0]![0]).toBe(job);
    expect(JSON.stringify(job)).toBe(before);
    expect(JSON.stringify(t.diagnostics)).not.toContain('AUTH_PASSWORD');
    expect(t.quiesce.mock.calls.length).toBe(2);
  });
  it('passes the profile to the runner and records the run after the spawn', async () => {
    const t = deps();
    const profile = { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] };
    const recordRun = vi.fn(async () => { t.order.push('record'); });
    const withSelection = { ...(job as object), selection: { releaseId: 'r1' } } as never;
    const result = launchManagedEpicGame(withSelection, { ...t.d, profile: async () => profile, recordRun } as never);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.runner.launch.mock.calls[0]![4]).toBe(profile);
    expect(recordRun).toHaveBeenCalledWith(withSelection, { runner: 'r1', order: 0 });
    expect(t.order.indexOf('record')).toBeGreaterThan(t.order.findIndex(x => x.startsWith('spawn:')));
  });
  it('still launches when the profile lookup or recordRun fails, reporting only codes', async () => {
    const t = deps();
    const withSelection = { ...(job as object), selection: { releaseId: 'r1' } } as never;
    const result = launchManagedEpicGame(withSelection, { ...t.d, profile: async () => { throw new Error('PROFILE-SECRET'); },
      recordRun: async () => { throw new Error('RECORD-SECRET'); } } as never);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.runner.launch.mock.calls[0]![4]).toEqual(expect.objectContaining({ runner: null, env: {}, addArgs: [], removeArgs: [], toggles: { 'community-fixes': expect.objectContaining({ value: false }) } }));
    expect(JSON.stringify(t.diagnostics)).not.toContain('SECRET');
  });
  it('launches and records the journal copy of the job after the profile may have switched the runner', async () => {
    const t = deps();
    const stale = { ...(job as object), selection: { releaseId: 'old' } } as never;
    const fresh = { ...(job as object), selection: { releaseId: 'new' } } as never;
    const recordRun = vi.fn(async () => {});
    const profile = { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] };
    const result = launchManagedEpicGame(stale, { ...t.d, profile: async () => profile, refresh: () => fresh, recordRun } as never);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.runner.launch.mock.calls[0]![0]).toBe(fresh);
    expect(recordRun).toHaveBeenCalledWith(fresh, { runner: 'new', order: 0 });
  });
  it('a launch blocked by a failed Proton build switch stops before the lease and exchange code, and carries the reason', async () => {
    const t = deps();
    const { LaunchBlockedError } = await import('../launch-profile/launch-blocked');
    const result = await launchManagedEpicGame(job, { ...t.d, profile: async () => { throw new LaunchBlockedError("Couldn't prepare X. Check your connection and try again, or pick another Proton build in Launch settings."); } } as never);
    expect(result).toEqual({ ok: false, reason: 'open-failed', notice: "Couldn't prepare X. Check your connection and try again, or pick another Proton build in Launch settings." });
    expect(t.runner.launch).not.toHaveBeenCalled();
    expect(t.order).not.toContain('lease');
    expect(t.order).not.toContain('params');
  });
  it('hands the launch preparation notice to the result of a launch that went ahead', async () => {
    const t = deps();
    const result = launchManagedEpicGame(job, { ...t.d, launchNotice: () => 'Heads up.' } as never);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true, notice: 'Heads up.' });
  });
  it('resolves the profile (and any runner switch) before the lease and the exchange code, and passes the launch signal', async () => {
    const t = deps();
    const profile = { runner: null, env: {}, addArgs: [], removeArgs: [], toggles: {}, ignored: [] };
    const controller = new AbortController();
    const resolve = vi.fn(async (_j: unknown, _s?: unknown) => { t.order.push('profile'); return profile; });
    const result = launchManagedEpicGame(job, { ...t.d, signal: controller.signal, profile: resolve } as never);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.order.indexOf('profile')).toBeLessThan(t.order.indexOf('lease'));
    expect(t.order.indexOf('profile')).toBeLessThan(t.order.indexOf('params'));
    expect(resolve.mock.calls[0]![1]).toBe(controller.signal);
    expect(t.runner.launch.mock.calls[0]![4]).toBe(profile);
  });
  it('launches offline without syncing', async () => {
    const t = deps(false);
    const result = launchManagedEpicGame(job, t.d as never);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.backend.syncSaves).not.toHaveBeenCalled();
    expect(t.backend.launchParams).toHaveBeenCalledWith(expect.any(String), true, expect.anything());
    expect(t.diagnostics).toContainEqual({ event: 'launch', code: 'offline' });
    await vi.waitFor(() => expect(t.release).toHaveBeenCalledTimes(1));
    t.net.online = true; await new Promise(r => setTimeout(r, 20));
    expect(t.backend.syncSaves).not.toHaveBeenCalled();
  });
  it('refuses changed content before taking the lease', async () => {
    const t = deps(); t.checkContent.mockResolvedValue('changed');
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'invalid-route' });
    expect(t.order).toEqual(['quiesce']); expect(t.runner.launch).not.toHaveBeenCalled();
  });
  it('does not launch on stale saves when the pre-launch download fails, and releases the lease', async () => {
    const t = deps(); t.backend.syncSaves.mockRejectedValue(new Error('boom AUTH_PASSWORD'));
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'open-failed' });
    expect(t.runner.launch).not.toHaveBeenCalled(); expect(t.release).toHaveBeenCalledTimes(1);
    expect(t.diagnostics).toEqual([{ event: 'launch', code: 'cloud-sync-failed' }]);
  });
  it('an unknown content check launches only when the last known result was ok', async () => {
    const t = deps(); t.checkContent.mockResolvedValue('unknown' as never);
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'invalid-route' });
    const u = deps(); u.checkContent.mockResolvedValue('unknown' as never);
    const result = launchManagedEpicGame(job, { ...u.d, cachedContent: () => 'ok' } as never); u.finish();
    await expect(result).resolves.toEqual({ ok: true });
  });
  it('releases the lease when the spawn fails', async () => {
    const t = deps(); t.runner.launch.mockRejectedValue(new Error('no'));
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'open-failed' });
    expect(t.release).toHaveBeenCalledTimes(1);
  });
  it('records a failed post-exit upload as pending and uploads it first at the next launch', async () => {
    const t = deps(); const result = launchManagedEpicGame(job, t.d as never);
    await vi.waitFor(() => expect(t.runner.launch).toHaveBeenCalled());
    t.backend.syncSaves.mockRejectedValueOnce(new Error('x'));
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    await vi.waitFor(() => expect(t.diagnostics).toContainEqual({ event: 'launch', code: 'cloud-upload-failed' }));
    await vi.waitFor(() => expect(t.cloud.markUploadPending).toHaveBeenCalledOnce());
    expect(t.release).toHaveBeenCalledTimes(2);
    expect(t.saves.pending).toBe(true);
    t.order.length = 0; t.saves.report = 'same';
    const next = deps(); Object.assign(next.saves, t.saves);
    const again = launchManagedEpicGame(job, next.d as never); next.finish();
    await expect(again).resolves.toEqual({ ok: true });
    expect(next.order.slice(0, 6)).toEqual(['quiesce', 'check', 'lease', 'sync:upload', 'synced:upload', 'sync:report']);
    expect(next.saves.pending).toBe(false);
  });
  it('an upload the cloud refused (cloud became newer) stays owed and does not move the baseline', async () => {
    const t = deps(); const result = launchManagedEpicGame(job, t.d as never);
    await vi.waitFor(() => expect(t.runner.launch).toHaveBeenCalled());
    t.backend.syncSaves.mockResolvedValueOnce('remote-newer' as never);
    t.cloud.synced.mockClear(); t.saves.local = '2:9:5000';
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    await vi.waitFor(() => expect(t.saves.pending).toBe(true));
    expect(t.cloud.synced).not.toHaveBeenCalled();
    expect(t.saves.baseline).toBe('1:3:1000');
  });
  it('cloud newer and this device\'s saves changed since the last sync: holds, never downloads or spawns', async () => {
    const t = deps(); t.saves.local = '2:9:5000';
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'invalid-route' });
    expect(t.cloud.hold).toHaveBeenCalledOnce();
    expect(t.backend.syncSaves).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), 'download', expect.anything());
    expect(t.runner.launch).not.toHaveBeenCalled();
    expect(t.release).toHaveBeenCalledTimes(1);
    expect(t.diagnostics).toContainEqual({ event: 'launch', code: 'cloud-hold' });
  });
  it('cloud newer with no remembered baseline holds too', async () => {
    const t = deps(); t.saves.baseline = null;
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'invalid-route' });
    expect(t.cloud.hold).toHaveBeenCalledOnce();
    expect(t.runner.launch).not.toHaveBeenCalled();
  });
  it('cloud newer with no local saves at all just downloads', async () => {
    const t = deps(); t.saves.baseline = null; t.saves.files = 0; t.saves.local = '0:0:0';
    const result = launchManagedEpicGame(job, t.d as never); t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.order).toContain('sync:download');
    expect(t.cloud.hold).not.toHaveBeenCalled();
  });
  it('an unreadable local save folder is never treated as unchanged', async () => {
    const t = deps(); t.cloud.fingerprint.mockRejectedValueOnce(new Error('EACCES'));
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'invalid-route' });
    expect(t.cloud.hold).toHaveBeenCalledOnce();
  });
  it('an adopted game whose cloud state is unknown and has no baseline holds (adoption reported unknown)', async () => {
    const t = deps(); t.saves.report = 'unknown'; t.saves.baseline = null;
    await expect(launchManagedEpicGame(adoptedJob, t.d as never)).resolves.toEqual({ ok: false, reason: 'invalid-route' });
    expect(t.cloud.hold).toHaveBeenCalledOnce();
    expect(t.runner.launch).not.toHaveBeenCalled();
    // Once a sync has given it a baseline, an unknown report no longer blocks play.
    const u = deps(); u.saves.report = 'unknown';
    const result = launchManagedEpicGame(adoptedJob, u.d as never); u.finish();
    await expect(result).resolves.toEqual({ ok: true });
  });
  it('a cloud save that is up to date plays without downloading and refreshes the baseline', async () => {
    const t = deps(); t.saves.report = 'same'; t.saves.baseline = null;
    const result = launchManagedEpicGame(job, t.d as never); t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.order).not.toContain('sync:download');
    expect(t.order).toContain('synced:same');
  });
  it('a busy Epic lease is reported as busy, not a generic failure', async () => {
    const t = deps(); (t.d as any).lease = async () => { throw new GogError('busy'); };
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'busy' });
    (t.d as any).online = async () => { throw new GogError('busy'); };
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(t.runner.launch).not.toHaveBeenCalled();
  });
  it('releases the lease when launchParams throws', async () => {
    const t = deps(); t.backend.launchParams.mockRejectedValue(new Error('no'));
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'open-failed' });
    expect(t.release).toHaveBeenCalledTimes(1);
  });
  it('skips the upload with a diagnostic when the network is down at exit', async () => {
    const t = deps(); const result = launchManagedEpicGame(job, t.d as never);
    await vi.waitFor(() => expect(t.runner.launch).toHaveBeenCalled());
    t.net.online = false; t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    await vi.waitFor(() => expect(t.diagnostics).toContainEqual({ event: 'launch', code: 'cloud-upload-skipped-offline' }));
    expect(t.backend.syncSaves).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), 'upload', expect.anything());
    await vi.waitFor(() => expect(t.saves.pending).toBe(true));
  });
  it('a throwing release does not turn a successful spawn into a failure', async () => {
    const t = deps(); t.release.mockImplementationOnce(() => { throw new Error('x'); });
    const result = launchManagedEpicGame(job, t.d as never); t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.diagnostics).toContainEqual({ event: 'launch', code: 'lease-release-failed' });
    await vi.waitFor(() => expect(t.order).toContain('sync:upload'));
  });
});
