// Run with Electron, not Node. See the release runbook for the bundle command and invocation.
// This opens the real login form but never exchanges a code or reads account data.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const modulePath = process.argv[2];
if (!modulePath) { console.error('Pass the bundled login-window module path.'); app.exit(1); }
else {
  const loaded = await import(pathToFileURL(resolve(modulePath)).href);
  const openGogLogin = loaded.openGogLogin ?? loaded.default.openGogLogin;
  const profile = mkdtempSync(join(tmpdir(), 'loadkit-gog-window-'));
  app.setPath('userData', profile);
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const controller = new AbortController();
    let success = false;
    try {
      const result = openGogLogin(controller.signal).then(() => 'unexpected-auth', error => error.code);
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      let timer;
      const loaded = await Promise.race([
        new Promise(resolve => wc.once('dom-ready', () => resolve(true))),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 20000); }),
      ]);
      clearTimeout(timer);
      const inputs = loaded ? await wc.executeJavaScript('document.querySelectorAll("input").length') : 0;
      const origin = new URL(wc.getURL()).origin;
      const prefs = wc.getLastWebPreferences();
      controller.abort();
      const cancellation = await result;
      const remainingWindows = BrowserWindow.getAllWindows().length;
      success = loaded && inputs > 0 && origin === 'https://login.gog.com' && prefs.sandbox && !prefs.nodeIntegration && prefs.contextIsolation && !prefs.preload && cancellation === 'cancelled' && remainingWindows === 0;
      console.log(JSON.stringify({ loaded, inputs, origin, sandbox: prefs.sandbox, nodeIntegration: prefs.nodeIntegration, contextIsolation: prefs.contextIsolation, preload: !!prefs.preload, cancellation, remainingWindows }));
    } catch { controller.abort(); console.error('GOG native login smoke failed. No credentials were exchanged.'); }
    finally { try { rmSync(profile, { recursive: true, force: true }); } catch {} app.exit(success ? 0 : 1); }
  });
}
