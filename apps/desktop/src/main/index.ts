import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import { getPlatformInfo } from './platform';
import { loadCatalog } from './catalog';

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
    createWindow();
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
