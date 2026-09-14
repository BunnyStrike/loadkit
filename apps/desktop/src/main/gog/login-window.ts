import { randomUUID } from 'node:crypto';
import { BrowserWindow } from 'electron';
import { GOG_AUTH_URL, GogError } from './provider';

/** A single-use, isolated provider window. No Loadkit preload, persistent cookies or code IPC. */
export function openGogLogin(signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(new GogError('cancelled'));
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({ width: 720, height: 800, title: 'Sign in to GOG - auth.gog.com',
      autoHideMenuBar: true, webPreferences: { partition: `gog-login-${randomUUID()}`, sandbox: true,
        nodeIntegration: false, contextIsolation: true, webSecurity: true },
    });
    win.setMenu(null);
    const web = win.webContents;
    const session = web.session;
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    web.setWindowOpenHandler(() => ({ action: 'deny' }));
    let settled = false;
    const finish = async (code?: string, error = new GogError('cancelled')) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (!win.isDestroyed()) win.destroy();
      try { await session.clearStorageData(); await session.clearCache(); }
      catch { reject(new GogError('storage')); return; }
      if (code) resolve(code); else reject(error);
    };
    const abort = () => { void finish(); };
    const timer = setTimeout(abort, 5 * 60_000);
    signal.addEventListener('abort', abort, { once: true });
    const navigate = (event: { preventDefault(): void }, raw: string) => {
      if (settled) { event.preventDefault(); return; }
      try {
        const url = new URL(raw);
        const allowed = url.protocol === 'https:' && !url.username && !url.password && !url.port
          && ['auth.gog.com', 'login.gog.com', 'accounts.gog.com', 'embed.gog.com', 'www.gog.com'].includes(url.hostname);
        if (!allowed) throw new GogError('invalid');
        if (url.origin === 'https://embed.gog.com' && url.pathname === '/on_login_success') {
          event.preventDefault();
          const codes = url.searchParams.getAll('code');
          if (url.searchParams.get('origin') !== 'client' || codes.length !== 1 || !codes[0] || codes[0].length > 4096 || url.searchParams.has('error')) throw new GogError('invalid');
          void finish(codes[0]);
        }
      } catch { event.preventDefault(); void finish(undefined, new GogError('invalid')); }
    };
    web.on('will-navigate', navigate);
    web.on('will-redirect', (event, url, _inPlace, mainFrame) => { if (mainFrame) navigate(event, url); });
    web.on('will-attach-webview', (event) => event.preventDefault());
    web.on('page-title-updated', (event) => event.preventDefault());
    web.on('did-fail-load', (_event, errorCode, _description, _url, mainFrame) => {
      if (mainFrame && errorCode !== -3) void finish(undefined, new GogError());
    });
    win.on('closed', abort);
    void win.loadURL(GOG_AUTH_URL).catch(() => { void finish(undefined, new GogError()); });
  });
}
