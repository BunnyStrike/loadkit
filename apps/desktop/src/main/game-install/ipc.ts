import type { IpcMain, WebContents } from 'electron';
import type { ManagedGameInstallApi } from '../../shared/game-install';

export function registerManagedGameInstallIpc(ipc: Pick<IpcMain, 'handle'>, service: ManagedGameInstallApi,
  trusted: (sender: WebContents) => boolean) {
  for (const method of ['get', 'start', 'retry', 'cancel'] as const) {
    ipc.handle(`loadkit:gameInstall:${method}`, (event, ...args: unknown[]) => {
      if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame)
        throw new Error('Untrusted game installation request.');
      const value = args[0];
      const valid = method === 'get' || method === 'start'
        ? typeof value === 'string' && /^\d+$/.test(value)
        : typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
      if (args.length !== 1 || !valid) throw new Error('Invalid game installation request.');
      return service[method](value as string);
    });
  }
}
