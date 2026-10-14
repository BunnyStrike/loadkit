// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { registerManagedEpicInstallIpc } from './epic-ipc';
import { EpicInstallError } from './epic-service';
import { LegendaryError } from '../epic/legendary';
import { ContentChangedError } from '../epic/verify-install';
import { InstallPlanChangedError } from './executor';

function setup(trusted = true) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipc = { handle: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, handler) };
  const service = { get: vi.fn(async () => null), start: vi.fn(async () => ({})), adopt: vi.fn(async () => ({})), retry: vi.fn(async () => ({})),
    cancel: vi.fn(async () => {}), update: vi.fn(async () => ({})), repair: vi.fn(async () => ({})), resolveCloud: vi.fn(async () => ({})),
    adoptable: vi.fn(async () => [{ appName: 'a', title: 'A' }]) };
  const sender = { mainFrame: {} };
  const owner = vi.fn(async () => 'user-1');
  registerManagedEpicInstallIpc(ipc as never, service as never, candidate => trusted && candidate === sender, owner);
  return { handlers, service, owner, event: { sender, senderFrame: sender.mainFrame }, sender };
}
const id = () => crypto.randomUUID();
const app = 'dc9d2e595d0e4650b35d659f90d41059';

it('rejects an untrusted sender or frame before touching the service', () => {
  const s = setup(false);
  expect(() => s.handlers.get('loadkit:epicInstall:start')!(s.event, app)).toThrow('Untrusted');
  const t = setup();
  expect(() => t.handlers.get('loadkit:epicInstall:start')!({ sender: t.sender, senderFrame: {} }, app)).toThrow('Untrusted');
  expect(t.service.start).not.toHaveBeenCalled();
});
it('validates app names, job ids and the cloud choice, then forwards valid calls', async () => {
  const s = setup(); const h = (name: string) => s.handlers.get(`loadkit:epicInstall:${name}`)!;
  for (const bad of ['../x', 'a/b', '', 5, undefined]) for (const m of ['get', 'start', 'adopt'])
    expect(() => h(m)(s.event, bad)).toThrow('Invalid');
  for (const m of ['retry', 'cancel', 'update', 'repair']) {
    expect(() => h(m)(s.event, 'not-a-uuid')).toThrow('Invalid');
    expect(() => h(m)(s.event, id(), 'extra')).toThrow('Invalid');
  }
  expect(() => h('resolveCloud')(s.event, id(), 'maybe')).toThrow('Invalid');
  expect(() => h('resolveCloud')(s.event, id())).toThrow('Invalid');
  expect(() => h('adoptable')(s.event, 'x')).toThrow('Invalid');
  expect(s.service.start).not.toHaveBeenCalled();
  await h('get')(s.event, app); await h('start')(s.event, app); await h('adopt')(s.event, app);
  expect(s.service.get).toHaveBeenCalledWith(app); expect(s.service.adopt).toHaveBeenCalledWith(app);
  const job = id();
  for (const m of ['retry', 'cancel', 'update', 'repair'] as const) { await h(m)(s.event, job); expect(s.service[m]).toHaveBeenCalledWith(job); }
  await h('resolveCloud')(s.event, job, 'use-cloud'); expect(s.service.resolveCloud).toHaveBeenCalledWith(job, 'use-cloud');
  await expect(h('adoptable')(s.event)).resolves.toEqual([{ appName: 'a', title: 'A' }]);
  expect(s.service.adoptable).toHaveBeenCalledWith('user-1');
});
it('passes through only fixed-message errors and hides everything else', async () => {
  const s = setup(); const start = s.handlers.get('loadkit:epicInstall:start')!;
  const generic = 'The Epic operation could not finish. Try again.';
  for (const safe of [new EpicInstallError('Connect Epic on this device before installing a game.'), new LegendaryError('backend'),
    new ContentChangedError(), new InstallPlanChangedError()]) {
    s.service.start.mockRejectedValueOnce(safe);
    await expect(start(s.event, app)).rejects.toThrow(safe.message);
  }
  for (const unsafe of [new Error('ENOENT: /home/me/.config/secret-token'), Object.assign(new Error('legendary --token abc123 failed'), { name: 'BackendCommandError' }), 'string', null]) {
    s.service.start.mockRejectedValueOnce(unsafe);
    const error = await start(s.event, app).catch((e: Error) => e);
    expect(error.message).toBe(generic);
    expect(String(error.stack ?? '')).not.toContain('abc123');
  }
});

it('the unavailable Epic service launches nothing and explains mutations without leaking details', async () => {
  const { createUnavailableManagedEpicInstallService } = await import('./epic-service');
  const service = createUnavailableManagedEpicInstallService();
  expect(service.installed('u')).toEqual([]); expect(service.readyJob('a', 'u')).toBeUndefined();
  expect(await service.get('a')).toBeNull(); expect(await service.adoptable('u')).toEqual([]);
  await expect(service.start('a')).rejects.toThrow('Epic installation history could not be read');
  const s = setup(); s.service.start.mockImplementationOnce(service.start as never);
  await expect(s.handlers.get('loadkit:epicInstall:start')!(s.event, app)).rejects.toThrow('Epic installation history');
});
