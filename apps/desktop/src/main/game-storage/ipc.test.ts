// @vitest-environment node
import { expect, it, vi } from 'vitest';
const methods = vi.hoisted(() => ({ get: vi.fn(), select: vi.fn(), browse: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/fixture' }, dialog: { showOpenDialog: vi.fn() } }));
vi.mock('./index', () => ({ createGameStorage: () => methods }));
import { registerGameStorageIpc } from './ipc';
it('accepts only the trusted main frame and validated storage choices', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const sender = { mainFrame: {} };
  registerGameStorageIpc({ handle: (name, handler) => { handlers.set(name, handler as (...args: unknown[]) => unknown); } }, candidate => candidate === sender);
  const select = handlers.get('loadkit:gameStorage:select')!;
  expect(() => select({ sender, senderFrame: {} }, 'home')).toThrow('Untrusted');
  expect(() => select({ sender, senderFrame: sender.mainFrame }, '../outside', 'extra')).toThrow('Invalid');
  select({ sender, senderFrame: sender.mainFrame }, 'home');
  expect(methods.select).toHaveBeenCalledWith('home');
});
