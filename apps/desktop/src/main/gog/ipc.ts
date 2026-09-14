import type { IpcMain, WebContents } from 'electron';
import type { GogAccountApi } from '../../shared/gog';
import { GogError } from './provider';
export function registerGogIpc(ipc: Pick<IpcMain, 'handle'>, service: GogAccountApi, trusted: (sender: WebContents) => boolean, provider = 'gog') {
  const methods = ['getLibrary', 'connect', 'confirm', 'cancel', 'refresh', 'disconnect', 'save', 'disconnectEverywhere'] as const;
  for (const method of methods) {
    ipc.handle(`loadkit:${provider}:${method}`, (event, ...args: unknown[]) => {
      if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new GogError('session');
      if (method === 'confirm') {
        if (args.length !== 2 || typeof args[0] !== 'string' || args[0].length > 100 || typeof args[1] !== 'boolean') throw new GogError('invalid');
        return service.confirm(args[0], args[1]);
      }
      if (args.length) throw new GogError('invalid');
      return service[method]();
    });
  }
}
