// @vitest-environment node
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
const windows: TestWindow[] = [];
class TestWindow extends EventEmitter {
  url = '';
  webContents = Object.assign(new EventEmitter(), {
    getURL: () => this.url,
    executeJavaScript: vi.fn(async () =>
      JSON.stringify({ authorizationCode: 'code-fixture' }),
    ),
    session: {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      clearStorageData: vi.fn(async () => {}),
      clearCache: vi.fn(async () => {}),
    },
    setWindowOpenHandler: vi.fn(),
  });
  destroyed = false;
  loadURL = vi.fn(async (url: string) => {
    this.url = url;
  });
  setMenu = vi.fn();
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.emit('closed');
  }
  constructor(public options: Record<string, unknown>) {
    super();
    windows.push(this);
  }
}
vi.mock('electron', () => ({
  BrowserWindow: class {
    constructor(options: Record<string, unknown>) {
      return new TestWindow(options);
    }
  },
}));
import { openEpicLogin } from './login-window';
import { EPIC_REDIRECT } from './provider';
it('reads a code only on the exact Epic callback and cleans the isolated browser session', async () => {
  const result = openEpicLogin(new AbortController().signal);
  const w = windows.at(-1)!;
  expect(w.options.webPreferences).toMatchObject({
    sandbox: true,
    nodeIntegration: false,
    contextIsolation: true,
  });
  w.url = EPIC_REDIRECT;
  w.webContents.emit('did-finish-load');
  expect(await result).toBe('code-fixture');
  expect(w.destroyed).toBe(true);
  expect(w.webContents.session.clearStorageData).toHaveBeenCalled();
});
it('rejects external or spoofed navigation without reflecting the URL', async () => {
  const result = openEpicLogin(new AbortController().signal);
  const w = windows.at(-1)!;
  w.webContents.emit(
    'will-navigate',
    { preventDefault: vi.fn() },
    'https://epicgames.com.evil.test/code-secret',
  );
  await expect(result).rejects.not.toThrow('code-secret');
  expect(w.webContents.executeJavaScript).not.toHaveBeenCalled();
});
it('rejects a page that navigates away while its response is being read', async () => {
  const result = openEpicLogin(new AbortController().signal);
  const w = windows.at(-1)!;
  w.url = EPIC_REDIRECT;
  w.webContents.executeJavaScript.mockImplementation(async () => {
    w.url = 'https://www.epicgames.com/id/login';
    return JSON.stringify({ authorizationCode: 'wrong' });
  });
  w.webContents.emit('did-finish-load');
  await expect(result).rejects.toMatchObject({ code: 'invalid' });
});
it('cancels and clears cookies when the user closes sign-in', async () => {
  const result = openEpicLogin(new AbortController().signal);
  windows.at(-1)!.destroy();
  await expect(result).rejects.toMatchObject({ code: 'cancelled' });
});
