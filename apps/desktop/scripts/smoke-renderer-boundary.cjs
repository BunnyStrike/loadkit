/* eslint-disable @typescript-eslint/no-require-imports -- Electron native fixture runs as CommonJS. */
// Synthetic local acceptance. Never starts the app, accesses accounts, or opens a real browser.
// Build with LOADKIT_BOUNDARY_SMOKE_BUILD=1 pnpm --filter @novalite/loadkit-desktop build.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const http = require('node:http');
const directory = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'loadkit-boundary-'));
const profile = path.join(directory, 'profile');
require('node:fs').mkdirSync(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
let server;
let exitCode = 0;
// Keep the process alive until asynchronous cleanup and the explicit verdict exit finish.
app.on('window-all-closed', () => {});
const windows = [];
const pause = () => new Promise(resolve => setTimeout(resolve, 150));
const timeout = setTimeout(() => { console.error('Renderer boundary fixture timed out'); app.exit(1); }, 30000);
app.whenReady().then(async () => {
  const { createRendererBoundary, rendererDocument, rendererPreferences } = await import('../out/main/boundary-runtime.js');
  const html = '<!doctype html><a id="source" style="display:block;width:300px;height:80px" href="https://example.org/source">Source</a>';
  const index = path.join(directory, 'index.html');
  const foreign = path.join(directory, 'foreign.html');
  await fs.writeFile(index, html); await fs.writeFile(foreign, '<h1>Foreign document</h1>');
  const trustedFile = rendererDocument(true, index, 'https://ignored.invalid/');
  const shippingPreload = path.resolve(__dirname, '../out/preload/index.cjs');
  const opened = [];
  let calls = 0;
  const boundary = createRendererBoundary(ipcMain, trustedFile);
  boundary.ipc.handle('loadkit:getPlatformInfo', () => { calls++; return 'trusted-fixture'; });
  boundary.registerBrowserLinks(async url => { opened.push(url); });
  const create = (preload, document, guard, extra = {}) => {
    const win = new BrowserWindow({ show: false, width: 500, height: 300,
      webPreferences: { ...rendererPreferences(preload, document), ...extra } });
    windows.push(win); guard.register(win); return win;
  };
  const win = create(shippingPreload, trustedFile, boundary);
  await win.loadFile(index);
  assert.equal(await win.webContents.executeJavaScript('window.loadkit.getPlatformInfo()'), 'trusted-fixture');
  assert.equal(calls, 1);
  await win.webContents.executeJavaScript('document.querySelector("a").click()'); await pause();
  assert.equal(opened.length, 0); assert.equal(win.webContents.getURL(), trustedFile);
  win.webContents.sendInputEvent({ type: 'mouseDown', x: 30, y: 30, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: 30, y: 30, button: 'left', clickCount: 1 });
  await pause();
  assert.deepEqual(opened, ['https://example.org/source']);
  assert.equal(win.webContents.getURL(), trustedFile);
  await win.webContents.executeJavaScript(`location.href = ${JSON.stringify(pathToFileURL(foreign).href)}`); await pause();
  assert.equal(win.webContents.getURL(), trustedFile);
  await win.webContents.executeJavaScript('window.open("https://example.org/popup")'); await pause();
  assert.equal(BrowserWindow.getAllWindows().length, 1); assert.equal(opened.length, 1);
  await win.webContents.executeJavaScript('const frame = document.createElement("iframe"); frame.srcdoc="<p>child</p>"; document.body.append(frame)');
  await pause();
  assert.equal(await win.webContents.executeJavaScript('typeof document.querySelector("iframe").contentWindow.loadkit'), 'undefined');
  // Main-process loadURL bypasses navigation events: independently exercise shipping preload rejection.
  await win.loadURL(pathToFileURL(foreign).href);
  assert.equal(await win.webContents.executeJavaScript('typeof window.loadkit'), 'undefined');
  await win.loadURL('data:text/html,<h1>Foreign data</h1>');
  assert.equal(await win.webContents.executeJavaScript('typeof window.loadkit'), 'undefined');
  // Adversarial fixture preload can invoke IPC without the shipping bridge. Same registration
  // boundary and sandbox settings; this file is outside the app and never enters its bundle.
  const attack = path.join(directory, 'attack.cjs');
  await fs.writeFile(attack, `const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('attack', () => ipcRenderer.invoke('loadkit:getPlatformInfo').then(value => ({value}), () => ({denied:true})));`);
  const hostile = create(attack, trustedFile, boundary, { nodeIntegrationInSubFrames: true });
  await hostile.loadURL(trustedFile);
  assert.deepEqual(await hostile.webContents.executeJavaScript('attack()'), { value: 'trusted-fixture' });
  await hostile.webContents.executeJavaScript('const child = document.createElement("iframe"); child.srcdoc="<p>child</p>"; document.body.append(child)'); await pause();
  const childFrame = hostile.webContents.mainFrame.frames[0];
  assert.deepEqual(await childFrame.executeJavaScript('attack()'), { denied: true });
  await hostile.loadURL(pathToFileURL(foreign).href);
  assert.deepEqual(await hostile.webContents.executeJavaScript('attack()'), { denied: true });
  assert.equal(calls, 2);
  // A same-origin but different dev document must lose both preload and IPC authority.
  server = http.createServer((_req, response) => { response.end(html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const devDocument = rendererDocument(false, index, `http://127.0.0.1:${server.address().port}/`);
  const devGuard = createRendererBoundary(ipcMain, devDocument);
  let devCalls = 0;
  devGuard.ipc.handle('fixture:dev', () => { devCalls++; return 'dev'; });
  const dev = create(shippingPreload, devDocument, devGuard);
  await dev.loadURL(devDocument);
  assert.equal(await dev.webContents.executeJavaScript('typeof window.loadkit'), 'object');
  await dev.loadURL(devDocument + 'foreign');
  assert.equal(await dev.webContents.executeJavaScript('typeof window.loadkit'), 'undefined');
  const devAttack = path.join(directory, 'dev-attack.cjs');
  await fs.writeFile(devAttack, `const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('attack', () => ipcRenderer.invoke('fixture:dev').then(value => ({value}), () => ({denied:true})));`);
  const hostileDev = create(devAttack, devDocument, devGuard);
  await hostileDev.loadURL(devDocument);
  assert.deepEqual(await hostileDev.webContents.executeJavaScript('attack()'), { value: 'dev' });
  await hostileDev.loadURL(devDocument + 'foreign');
  assert.deepEqual(await hostileDev.webContents.executeJavaScript('attack()'), { denied: true });
  assert.equal(devCalls, 1);
  console.log(JSON.stringify({ ok: true, electron: process.versions.electron,
    sandboxedPreload: 'verified', trustedFileAndDev: 'verified', externalUserClick: 'verified',
    syntheticClick: 'denied', navigationAndPopup: 'denied', foreignPreload: 'denied', foreignAndChildIpc: 'denied', privilegedCalls: calls }));
}).catch(error => { console.error(error); exitCode = 1; }).finally(async () => {
  try {
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    server?.close();
    // Chromium can finish profile writes just after destroying its final renderer.
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    console.error('Fixture profile cleanup failed:', error.message);
    exitCode = 1;
  } finally {
    clearTimeout(timeout);
    app.exit(exitCode);
  }
});
