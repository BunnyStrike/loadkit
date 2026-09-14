// @vitest-environment node
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
const windows: TestWindow[] = [];
class TestWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), clearStorageData: vi.fn(async () => {}), clearCache: vi.fn(async () => {}) }, setWindowOpenHandler: vi.fn() });
  destroyed = false;
  loadURL = vi.fn(async () => {});
  setMenu = vi.fn();
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit('closed'); }
  constructor(public options: Record<string, unknown>) { super(); windows.push(this); }
}
vi.mock('electron', () => ({ BrowserWindow: class { constructor(options: Record<string, unknown>) { return new TestWindow(options); } } }));
import { openGogLogin } from './login-window';

it('intercepts only the exact main-frame callback, destroys the window and clears cookies', async () => {
  const promise = openGogLogin(new AbortController().signal);
  const w = windows.at(-1)!;
  const opts = w.options.webPreferences as Record<string, unknown>;
  expect(opts).toMatchObject({ sandbox: true, nodeIntegration: false, contextIsolation: true });
  expect(opts.preload).toBeUndefined();
  expect(String(opts.partition)).not.toMatch(/^persist:/);
  const event = { preventDefault: vi.fn() };
  w.webContents.emit('will-redirect', event, 'https://embed.gog.com/on_login_success?origin=client&code=secret-code', false, true);
  expect(await promise).toBe('secret-code');
  expect(event.preventDefault).toHaveBeenCalled();
  expect(w.destroyed).toBe(true);
  expect(w.webContents.session.clearStorageData).toHaveBeenCalled();
});
it.each(['https://embed.gog.com.evil.test/on_login_success?origin=client&code=x', 'file:///tmp/code', 'https://embed.gog.com/on_login_success?origin=client&code=x&code=y'])('rejects unsafe navigation without exposing its URL', async (url) => {
  const promise = openGogLogin(new AbortController().signal);
  const w = windows.at(-1)!;
  w.webContents.emit('will-navigate', { preventDefault: vi.fn() }, url);
  await expect(promise).rejects.not.toThrow(url);
  expect(w.destroyed).toBe(true);
});
it('ignores subframe codes and cancels on native window close', async () => {
  const promise = openGogLogin(new AbortController().signal);
  const w = windows.at(-1)!;
  w.webContents.emit('will-redirect', { preventDefault: vi.fn() }, 'https://embed.gog.com/on_login_success?origin=client&code=x', false, false);
  expect(w.destroyed).toBe(false);
  w.destroy();
  await expect(promise).rejects.toMatchObject({ code: 'cancelled' });
});
it('abort closes the native window and cleans its temporary session', async () => {
  const controller = new AbortController(); const promise = openGogLogin(controller.signal);
  const w = windows.at(-1)!; controller.abort();
  await expect(promise).rejects.toMatchObject({ code: 'cancelled' });
  expect(w.destroyed).toBe(true);
});
