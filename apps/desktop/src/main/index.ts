import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import { join } from 'node:path';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { getPlatformInfo } from './platform';
import { loadCatalog } from './catalog';
import { getSteamRoot, listSteamUsers } from './steam/paths';
import { createSteamService } from './steam/index';
import { detectChromeFlatpak, installChromeFlatpak } from './steam/browser';
import { launchExternal } from './steam/launch';

const REMOTE_URL_RE = /^https?:\/\//i;

// Renderer-asset art paths (relative, e.g. "covers/netflix-hero.png") live next to the
// packaged app's resources; in dev they live in src. Mirrors seedPath() in catalog.ts.
function rendererAssetPath(relPath: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, relPath)
    : join(__dirname, '../../src/renderer', relPath);
}

async function fetchBuf(url: string): Promise<Buffer> {
  if (REMOTE_URL_RE.test(url)) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`fetch ${url} failed: ${res.status} ${res.statusText}`);
    return Buffer.from(await res.arrayBuffer());
  }
  return readFileSync(rendererAssetPath(url));
}

function buildSteamService() {
  const platform = process.platform;
  const home = os.homedir();
  const root = getSteamRoot(platform, process.env, home, existsSync);
  const users = root
    ? listSteamUsers(root, {
        readDirs: (p) => readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name),
        exists: existsSync,
      })
    : [];
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args);
  return createSteamService({
    platform, loadkitExe: app.getPath('exe'), root, users,
    chromePresent: platform === 'linux' ? detectChromeFlatpak(run) : false,
    readFile: (p) => (existsSync(p) ? readFileSync(p) : null),
    writeFile: (p, b) => writeFileSync(p, b),
    ensureDir: (p) => mkdirSync(p, { recursive: true }),
    fetchBuf,
    toJpeg: (b) => nativeImage.createFromBuffer(b).toJPEG(90),
    writeImage: (p, b) => writeFileSync(p, b),
    imageExists: existsSync,
    removeImage: (p) => { if (existsSync(p)) rmSync(p); },
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280, height: 800, show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: false },
  });
  win.on('ready-to-show', () => win.show());
  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.whenReady().then(() => {
    ipcMain.handle('loadkit:getPlatformInfo', () => getPlatformInfo());
    ipcMain.handle('loadkit:getCatalog', () => loadCatalog());
    ipcMain.handle('loadkit:getSteamStatus', () => buildSteamService().getStatus());
    ipcMain.handle('loadkit:isAddedToSteam', (_e, entry) => buildSteamService().isAdded(entry));
    ipcMain.handle('loadkit:addToSteam', (_e, entry) => buildSteamService().addToSteam(entry));
    ipcMain.handle('loadkit:removeFromSteam', (_e, entry) => buildSteamService().removeFromSteam(entry));
    ipcMain.handle('loadkit:launchExternal', (_e, entry) => launchExternal(entry, process.platform, spawn));
    ipcMain.handle('loadkit:installChrome', () => installChromeFlatpak((c, a) => spawnSync(c, a)));
    createWindow();
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
