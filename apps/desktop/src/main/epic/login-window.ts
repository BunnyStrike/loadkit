import { randomUUID } from 'node:crypto';
import { BrowserWindow } from 'electron';
import { EPIC_AUTH_URL, EPIC_REDIRECT, EpicError } from './provider';

/** A single-use, isolated provider window. No Loadkit preload, persistent cookies or code IPC. */
export function openEpicLogin(signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(new EpicError('cancelled'));
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      width: 720,
      height: 800,
      title: 'Sign in to Epic - epicgames.com',
      autoHideMenuBar: true,
      webPreferences: {
        partition: `epic-login-${randomUUID()}`,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
      },
    });
    win.setMenu(null);
    const web = win.webContents;
    const session = web.session;
    session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    session.setPermissionCheckHandler(() => false);
    web.setWindowOpenHandler(() => ({ action: 'deny' }));
    let settled = false;
    const finish = async (
      code?: string,
      error = new EpicError('cancelled'),
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (!win.isDestroyed()) win.destroy();
      try {
        await session.clearStorageData();
        await session.clearCache();
      } catch {
        reject(new EpicError('storage'));
        return;
      }
      if (code) resolve(code);
      else reject(error);
    };
    const abort = () => {
      void finish();
    };
    const timer = setTimeout(abort, 5 * 60_000);
    signal.addEventListener('abort', abort, { once: true });
    const navigate = (event: { preventDefault(): void }, raw: string) => {
      if (settled) {
        event.preventDefault();
        return;
      }
      try {
        const url = new URL(raw);
        const allowed =
          url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          !url.port &&
          (url.hostname === 'epicgames.com' ||
            url.hostname.endsWith('.epicgames.com'));
        if (!allowed) throw new EpicError('invalid');
      } catch {
        event.preventDefault();
        void finish(undefined, new EpicError('invalid'));
      }
    };
    web.on('did-finish-load', () => {
      void (async () => {
        if (settled) return;
        const current = new URL(web.getURL());
        const expected = new URL(EPIC_REDIRECT);
        if (
          current.origin !== expected.origin ||
          current.pathname !== expected.pathname
        )
          return;
        if (
          current.searchParams.getAll('clientId').length !== 1 ||
          current.searchParams.getAll('responseType').length !== 1 ||
          current.searchParams.get('clientId') !==
            expected.searchParams.get('clientId') ||
          current.searchParams.get('responseType') !== 'code'
        )
          throw new EpicError('invalid');
        const raw: unknown = await web.executeJavaScript(
          'document.body.innerText.slice(0, 16385)',
        );
        if (settled) return;
        if (
          web.getURL() !== current.href ||
          typeof raw !== 'string' ||
          raw.length > 16384
        )
          throw new EpicError('invalid');
        const parsed = JSON.parse(raw);
        if (
          typeof parsed.authorizationCode !== 'string' ||
          !parsed.authorizationCode ||
          parsed.authorizationCode.length > 4096 ||
          /[\x00-\x20\x7f]/.test(parsed.authorizationCode)
        )
          throw new EpicError('invalid');
        await finish(parsed.authorizationCode);
      })().catch(() => {
        void finish(undefined, new EpicError('invalid'));
      });
    });
    web.on('will-navigate', navigate);
    web.on('will-redirect', (event, url, _inPlace, mainFrame) => {
      if (mainFrame) navigate(event, url);
    });
    web.on('will-attach-webview', (event) => event.preventDefault());
    web.on('page-title-updated', (event) => event.preventDefault());
    web.on(
      'did-fail-load',
      (_event, errorCode, _description, _url, mainFrame) => {
        if (mainFrame && errorCode !== -3)
          void finish(undefined, new EpicError());
      },
    );
    win.on('closed', abort);
    void win.loadURL(EPIC_AUTH_URL).catch(() => {
      void finish(undefined, new EpicError());
    });
  });
}
