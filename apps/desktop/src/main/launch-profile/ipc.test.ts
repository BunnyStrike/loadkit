// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { registerLaunchProfileIpc } from './ipc';
import { LaunchProfileError } from './service';

function setup() {
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipc = { handle: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, handler) };
  const view = { installationId: 'x' };
  const service = { view: vi.fn(async () => view), setUser: vi.fn(async () => view), effectiveForLaunch: vi.fn(), recordRun: vi.fn() };
  const sender = { mainFrame: {} };
  registerLaunchProfileIpc(ipc as never, service as never, candidate => candidate === sender);
  const event = { sender, senderFrame: sender.mainFrame };
  return { handlers, service, sender, event, view,
    call: (name: string, ...args: unknown[]) => handlers.get(`loadkit:launchProfile:${name}`)!(event, ...args) };
}

describe('launch profile IPC', () => {
  it('rejects an untrusted sender or a non-main frame', async () => {
    const { handlers, service, sender } = setup();
    const view = handlers.get('loadkit:launchProfile:view')!;
    await expect(view({ sender: {}, senderFrame: {} }, 'gog', '1')).rejects.toThrow('Untrusted');
    await expect(view({ sender, senderFrame: {} }, 'gog', '1')).rejects.toThrow('Untrusted');
    await expect(handlers.get('loadkit:launchProfile:setUser')!({ sender, senderFrame: {} }, 'gog', '1', null)).rejects.toThrow('Untrusted');
    expect(service.view).not.toHaveBeenCalled();
  });

  it('validates store and game ids per store', async () => {
    const { call, service } = setup();
    await expect(call('view', 'steam', '1')).rejects.toThrow('Invalid');
    await expect(call('view', 'gog', '../1')).rejects.toThrow('Invalid');
    await expect(call('view', 'gog', 'Sugar')).rejects.toThrow('Invalid');
    await expect(call('view', 'epic', '-flag')).rejects.toThrow('Invalid');
    await expect(call('view', 'gog')).rejects.toThrow('Invalid');
    await expect(call('view', 'gog', '1', 5)).rejects.toThrow('Invalid');
    await expect(call('view', 'gog', '1', '')).rejects.toThrow('Invalid');
    await expect(call('view', 'gog', '1', '/g', 'extra')).rejects.toThrow('Invalid');
    expect(service.view).not.toHaveBeenCalled();
    await call('view', 'gog', '1207');
    await call('view', 'epic', 'Sugar');
    expect(service.view).toHaveBeenNthCalledWith(1, 'gog', '1207', undefined);
    expect(service.view).toHaveBeenNthCalledWith(2, 'epic', 'Sugar', undefined);
    await call('view', 'gog', '1207', '/games/Two');
    expect(service.view).toHaveBeenLastCalledWith('gog', '1207', '/games/Two');
  });

  it('saves a valid layer and passes the downgrade confirmation', async () => {
    const { call, service, view } = setup();
    expect(await call('setUser', 'gog', '1207', { toggles: { mangohud: true } })).toEqual({ ok: true, view });
    expect(service.setUser).toHaveBeenLastCalledWith('gog', '1207', { toggles: { mangohud: true } }, undefined, undefined);
    await call('setUser', 'gog', '1207', null, null, '/games/Two');
    expect(service.setUser).toHaveBeenLastCalledWith('gog', '1207', null, undefined, '/games/Two');
    await call('setUser', 'epic', 'Sugar', { runner: 'x' }, { allowDowngrade: true });
    expect(service.setUser).toHaveBeenLastCalledWith('epic', 'Sugar', { runner: 'x' }, { allowDowngrade: true }, undefined);
    await call('setUser', 'gog', '1207', null, undefined);
    expect(service.setUser).toHaveBeenLastCalledWith('gog', '1207', null, undefined, undefined);
  });

  it('passes on only known layer fields', async () => {
    const { call, service } = setup();
    await call('setUser', 'gog', '1207', { runner: 'x', source: { kind: 'recipe', recipeId: 'r', journalKey: 'k' }, confirmedDowngrade: true, extra: 1 });
    expect(service.setUser).toHaveBeenLastCalledWith('gog', '1207', { runner: 'x' }, undefined, undefined);
  });

  it('returns layer problems as data without calling the service', async () => {
    const { call, service } = setup();
    const result = await call('setUser', 'gog', '1207', { env: { LD_PRELOAD: '/x' } });
    expect(result).toMatchObject({ ok: false, code: 'invalid', errors: [{ field: 'env.LD_PRELOAD' }] });
    expect(service.setUser).not.toHaveBeenCalled();
  });

  it('rejects malformed arguments', async () => {
    const { call, service } = setup();
    await expect(call('setUser', 'steam', '1', null)).rejects.toThrow('Invalid');
    await expect(call('setUser', 'gog', '1')).rejects.toThrow('Invalid');
    await expect(call('setUser', 'gog', '1', [])).rejects.toThrow('Invalid');
    await expect(call('setUser', 'gog', '1', 'x')).rejects.toThrow('Invalid');
    await expect(call('setUser', 'gog', '1', null, { allowDowngrade: 'yes' })).rejects.toThrow('Invalid');
    await expect(call('setUser', 'gog', '1', null, { other: true })).rejects.toThrow('Invalid');
    expect(service.setUser).not.toHaveBeenCalled();
  });

  it('maps service refusals to data and sanitizes everything else', async () => {
    const { call, service } = setup();
    service.setUser.mockRejectedValueOnce(new LaunchProfileError('downgrade', 'New has run this game.'));
    expect(await call('setUser', 'gog', '1207', { runner: 'x' })).toEqual({ ok: false, code: 'downgrade', message: 'New has run this game.' });
    service.setUser.mockRejectedValueOnce(new LaunchProfileError('invalid', 'Some are not valid.', [{ field: 'runner', message: 'No.' }]));
    expect(await call('setUser', 'gog', '1207', { runner: 'x' })).toMatchObject({ ok: false, code: 'invalid', errors: [{ field: 'runner', message: 'No.' }] });
    service.setUser.mockRejectedValueOnce(new Error('EACCES: /home/deck/.config/loadkit/launch-profiles.json'));
    const result = await call('setUser', 'gog', '1207', null);
    expect(result).toEqual({ ok: false, code: 'unavailable', message: 'Launch settings could not be saved.' });
    service.view.mockRejectedValueOnce(new Error('ENOENT /secret/path'));
    const error = await call('view', 'gog', '1207').catch((e: Error) => e);
    expect((error as Error).message).toBe('Launch settings could not be loaded.');
  });
});
