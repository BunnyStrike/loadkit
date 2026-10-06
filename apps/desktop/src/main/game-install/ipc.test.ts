// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { registerManagedGameInstallIpc } from './ipc';

it('guards the main frame and validates every identifier before calling the service', () => {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const ipc = { handle: (name: string, handler: (...args: any[]) => unknown) => handlers.set(name, handler) };
  const service = { get: vi.fn(), start: vi.fn(), retry: vi.fn(), cancel: vi.fn() };
  const sender = { mainFrame: {} };
  registerManagedGameInstallIpc(ipc as never, service, candidate => candidate === sender);
  const event = { sender, senderFrame: sender.mainFrame };
  handlers.get('loadkit:gameInstall:start')!(event, '123');
  expect(service.start).toHaveBeenCalledWith('123');
  expect(() => handlers.get('loadkit:gameInstall:start')!({ sender, senderFrame: {} }, '123')).toThrow('Untrusted');
  expect(() => handlers.get('loadkit:gameInstall:get')!(event, '../123')).toThrow('Invalid');
  expect(() => handlers.get('loadkit:gameInstall:retry')!(event, 'not-a-uuid')).toThrow('Invalid');
  expect(() => handlers.get('loadkit:gameInstall:cancel')!(event, crypto.randomUUID(), 'extra')).toThrow('Invalid');
});
