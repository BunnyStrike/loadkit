import { describe, expect, it, vi } from 'vitest';
import { launchManagedEpicGame } from './epic-launch';

const job = { id: 'j', state: 'ready', launch: { kind: 'umu', args: ['x'] }, identity: { store: 'epic', gameId: 'dc9d2e595d0e4650b35d659f90d41059' } } as never;
function deps(online = true) {
  const net = { online };
  const order: string[] = [];
  let finish!: () => void;
  const exited = new Promise<void>(r => { finish = r; });
  const backend = {
    syncSaves: vi.fn(async (_a: string, _p: string, mode: string) => { order.push(`sync:${mode}`); return 'same' as const; }),
    launchParams: vi.fn(async () => { order.push('params'); return { game_parameters: ['-dx12'], user_parameters: [], egl_parameters: ['-AUTH_PASSWORD=SECRET', '-EpicPortal'],
      game_executable: 'AlanWake2.exe', game_directory: '/g', launch_command: ['wine'], working_directory: '/g', environment: {}, pre_launch_command: '', pre_launch_wait: false }; }),
  };
  const runner = { launch: vi.fn(async (_j: unknown, _s: unknown, _b: unknown, extra: string[]) => { order.push(`spawn:${extra.join(' ')}`); return { exited }; }) };
  const release = vi.fn(() => { order.push('release'); });
  const diagnostics: unknown[] = [];
  const quiesce = vi.fn(async () => { order.push('quiesce'); });
  const checkContent = vi.fn(async () => { order.push('check'); return 'ok' as 'ok' | 'changed'; });
  const d = { runner, backend, online: async () => net.online, quiesce, checkContent,
    lease: async () => { order.push('lease'); return { credentials: {} as never, displayName: 'P', saveCredentials: async () => {}, release }; },
    savePath: () => '/pfx/save', cloudSupported: async () => true, diagnostic: (e: unknown) => diagnostics.push(e) };
  return { net, order, finish, backend, runner, release, diagnostics, quiesce, checkContent, d };
}

describe('launchManagedEpicGame', () => {
  it('syncs down, passes auth args only to the spawn, releases the session while playing, syncs up after exit', async () => {
    const t = deps();
    const before = JSON.stringify(job);
    const result = launchManagedEpicGame(job, t.d as never);
    await vi.waitFor(() => expect(t.order).toContain('spawn:-dx12 -AUTH_PASSWORD=SECRET -EpicPortal'));
    expect(t.order.slice(0, 7)).toEqual(['quiesce', 'check', 'lease', 'sync:download', 'params', 'spawn:-dx12 -AUTH_PASSWORD=SECRET -EpicPortal', 'release']);
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    await vi.waitFor(() => expect(t.order).toContain('sync:upload'));
    await vi.waitFor(() => expect(t.release).toHaveBeenCalledTimes(2));
    expect(t.runner.launch.mock.calls[0]![0]).toBe(job);
    expect(JSON.stringify(job)).toBe(before);
    expect(JSON.stringify(t.diagnostics)).not.toContain('AUTH_PASSWORD');
    expect(t.quiesce.mock.calls.length).toBe(2);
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
  it('releases the lease when the spawn fails', async () => {
    const t = deps(); t.runner.launch.mockRejectedValue(new Error('no'));
    await expect(launchManagedEpicGame(job, t.d as never)).resolves.toEqual({ ok: false, reason: 'open-failed' });
    expect(t.release).toHaveBeenCalledTimes(1);
  });
  it('reports a failed post-exit upload only as a diagnostic', async () => {
    const t = deps(); const result = launchManagedEpicGame(job, t.d as never);
    await vi.waitFor(() => expect(t.runner.launch).toHaveBeenCalled());
    t.backend.syncSaves.mockRejectedValueOnce(new Error('x'));
    t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    await vi.waitFor(() => expect(t.diagnostics).toContainEqual({ event: 'launch', code: 'cloud-upload-failed' }));
    expect(t.release).toHaveBeenCalledTimes(2);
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
  });
  it('a throwing release does not turn a successful spawn into a failure', async () => {
    const t = deps(); t.release.mockImplementationOnce(() => { throw new Error('x'); });
    const result = launchManagedEpicGame(job, t.d as never); t.finish();
    await expect(result).resolves.toEqual({ ok: true });
    expect(t.diagnostics).toContainEqual({ event: 'launch', code: 'lease-release-failed' });
    await vi.waitFor(() => expect(t.order).toContain('sync:upload'));
  });
});
