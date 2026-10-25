import { z } from 'zod';
import { MOD_ID_PATTERN } from '@rig/catalog/mods-format';
import type { ModsMainApi } from '../../shared/mods';
interface Event {
  sender: { id: number; mainFrame: unknown };
  senderFrame: unknown;
}
interface Ipc {
  handle(channel: string, handler: (event: Event, ...args: unknown[]) => unknown): unknown;
}
export function registerModsIpc(ipc: Ipc, service: ModsMainApi, trusted: (id: number) => boolean, playRequests?: { rendererReady(): void }): void {
  const id = z.string().regex(/^[a-f0-9]{64}$/),
    mod = z.string().regex(MOD_ID_PATTERN),
    token = z.string().uuid();
  function bind<T extends unknown[]>(name: string, schema: z.ZodType<T>, fn: (...args: T) => unknown) {
    ipc.handle(`loadkit:mods:${name}`, (event, ...args) => {
      if (!trusted(event.sender.id) || event.senderFrame !== event.sender.mainFrame)
        throw new Error('Untrusted mod request');
      return fn(...schema.parse(args));
    });
  }
  bind('list', z.tuple([z.literal('steam:70')]), service.list);
  bind(
    'prepare',
    z.union([
      z.tuple([id, mod, z.enum(['install', 'update', 'remove'])]),
      z.tuple([id, mod, z.enum(['install', 'update', 'remove']), z.enum(['download', 'file'])]),
    ]),
    service.prepare,
  );
  bind('commit', z.union([z.tuple([token]), z.tuple([token, z.boolean()])]), service.commit);
  bind('cancel', z.tuple([token]), service.cancel);
  bind('recover', z.tuple([id, mod]), service.recover);
  bind('launch', z.tuple([id, mod]), service.launch);
  bind('openSource', z.tuple([mod]), service.openSource);
  bind('configureSteam', z.union([z.tuple([id, mod]), z.tuple([id, mod, z.boolean()])]), service.configureSteam);
  const tileOptions = z.object({ allowRestart: z.boolean().optional() }).strict();
  bind('addToSteam', z.union([z.tuple([mod]), z.tuple([mod, tileOptions])]), service.addToSteam);
  bind('removeFromSteam', z.union([z.tuple([mod]), z.tuple([mod, tileOptions])]), service.removeFromSteam);
  if (playRequests) bind('playRequestsReady', z.tuple([]), () => playRequests.rendererReady());
  bind('steamChangeResult', z.tuple([]), service.steamChangeResult);
  bind('dismissSteamChangeResult', z.tuple([]), service.dismissSteamChangeResult);
  bind('cancelDownload', z.tuple([]), service.cancelDownload);
  bind('chooseSteamRoot', z.tuple([]), service.chooseSteamRoot);
  bind('catalogStatus', z.tuple([]), service.catalogStatus);
  bind('resetCatalog', z.tuple([]), service.resetCatalog);
  bind('libraryMods', z.tuple([]), service.libraryMods);
  bind('modDevices', z.tuple([]), service.modDevices);
  bind('addToLibrary', z.tuple([mod]), service.addToLibrary);
  bind('removeFromLibrary', z.tuple([mod]), service.removeFromLibrary);
}
