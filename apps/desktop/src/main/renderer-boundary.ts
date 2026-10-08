import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { pathToFileURL } from 'node:url';
import { browserLink, isTrustedDocument, TRUSTED_DOCUMENT_ARGUMENT } from '../shared/renderer-trust';

export function rendererDocument(packaged: boolean, file: string, developmentUrl?: string): string {
  if (!packaged && developmentUrl) {
    const url = new URL(developmentUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid renderer development URL.');
    return url.href;
  }
  return pathToFileURL(file).href;
}

export function rendererPreferences(preload: string, document: string): Electron.WebPreferences {
  return { preload, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
    contextIsolation: true, webSecurity: true, webviewTag: false,
    additionalArguments: [TRUSTED_DOCUMENT_ARGUMENT + encodeURIComponent(document)] };
}

/** Every main-window IPC, including feature modules, goes through this registration adapter. */
export function createRendererBoundary(rawIpc: Pick<IpcMain, 'handle'>, document: string) {
  const windows = new Set<WebContents>();
  const trusted = (web: WebContents): boolean => !web.isDestroyed() && windows.has(web)
    && isTrustedDocument(web.getURL(), document) && isTrustedDocument(web.mainFrame.url, document);
  const assertSender = (event: IpcMainInvokeEvent): void => {
    if (!trusted(event.sender) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame
      || !isTrustedDocument(event.senderFrame.url, document)) throw new Error('Untrusted Loadkit request.');
  };
  const ipc: Pick<IpcMain, 'handle'> = {
    handle(channel, handler) {
      rawIpc.handle(channel, (event, ...args) => { assertSender(event); return handler(event, ...args); });
    },
  };
  return {
    ipc, assertSender, trusted,
    register(win: BrowserWindow): void {
      const web = win.webContents;
      windows.add(web);
      win.once('closed', () => windows.delete(web));
      web.on('will-navigate', (event, url) => { if (!isTrustedDocument(url, document)) event.preventDefault(); });
      web.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        if (!mainFrame || !isTrustedDocument(url, document)) event.preventDefault();
      });
      web.on('will-frame-navigate', (event) => {
        if (!event.isMainFrame || !isTrustedDocument(event.url, document)) event.preventDefault();
      });
      web.on('will-attach-webview', event => event.preventDefault());
      web.setWindowOpenHandler(() => ({ action: 'deny' }));
    },
    registerBrowserLinks(open: (url: string) => Promise<void>): void {
      ipc.handle('loadkit:openBrowserLink', (_event, raw: unknown) => {
        const url = browserLink(raw);
        if (!url) throw new Error('Unsupported browser link.');
        return open(url);
      });
    },
  };
}
