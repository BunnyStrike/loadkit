import { app, dialog, type IpcMain, type WebContents } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createGameStorage } from './index';
export function registerGameStorageIpc(ipc: Pick<IpcMain, 'handle'>, trusted: (sender: WebContents) => boolean) {
  const service = createGameStorage({
    home: homedir(), platform: process.platform,
    preferencePath: join(app.getPath('userData'), 'loadkit', 'game-storage.json'),
    chooseDirectory: async () => {
      const result = await dialog.showOpenDialog({ title: 'Choose your Loadkit game folder', properties: ['openDirectory', 'createDirectory'] });
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
  });
  for (const method of ['get', 'select', 'browse'] as const) {
    ipc.handle(`loadkit:gameStorage:${method}`, (event, ...args: unknown[]) => {
      if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted storage request');
      if (method === 'select') {
        if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 100) throw new Error('Invalid folder choice');
        return service.select(args[0]);
      }
      if (args.length) throw new Error('Invalid folder request');
      return service[method]();
    });
  }
  return service;
}
