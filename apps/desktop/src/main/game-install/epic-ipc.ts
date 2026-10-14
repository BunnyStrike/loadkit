import type { IpcMain, WebContents } from 'electron';
import type { ManagedEpicInstallApi } from '../../shared/game-install';
import { LegendaryError } from '../epic/legendary';
import { epicAppId } from '../epic/provider';
import { ContentChangedError } from '../epic/verify-install';
import { EpicInstallError, type ManagedEpicInstallService } from './epic-service';
import { InstallPlanChangedError } from './executor';

const JOB_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const GENERIC = 'The Epic operation could not finish. Try again.';

/** Only errors whose messages are fixed, user-safe wording reach the renderer (no argv, paths or tokens). */
export function epicErrorMessage(error: unknown): string {
  return error instanceof EpicInstallError || error instanceof LegendaryError || error instanceof ContentChangedError
    || error instanceof InstallPlanChangedError ? error.message : GENERIC;
}

type Method = keyof ManagedEpicInstallApi;
const APP_METHODS = ['get', 'start', 'adopt'] as const;
const JOB_METHODS = ['retry', 'cancel', 'update', 'repair'] as const;

export function registerManagedEpicInstallIpc(ipc: Pick<IpcMain, 'handle'>, service: ManagedEpicInstallService,
  trusted: (sender: WebContents) => boolean, owner: () => Promise<string | undefined>) {
  const guarded = (method: Method, run: (args: unknown[]) => Promise<unknown> | null) => {
    ipc.handle(`loadkit:epicInstall:${method}`, (event, ...args: unknown[]) => {
      if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted game installation request.');
      const result = run(args);
      if (result === null) throw new Error('Invalid game installation request.');
      return result.catch(error => { throw new Error(epicErrorMessage(error)); });
    });
  };
  const appName = (v: unknown): v is string => typeof v === 'string' && epicAppId.safeParse(v).success && /^[A-Za-z0-9]/.test(v);
  for (const method of APP_METHODS)
    guarded(method, args => args.length === 1 && appName(args[0]) ? service[method](args[0]) : null);
  for (const method of JOB_METHODS)
    guarded(method, args => args.length === 1 && typeof args[0] === 'string' && JOB_ID.test(args[0]) ? service[method](args[0]) : null);
  guarded('resolveCloud', args => args.length === 2 && typeof args[0] === 'string' && JOB_ID.test(args[0])
    && (args[1] === 'keep-local' || args[1] === 'use-cloud') ? service.resolveCloud(args[0], args[1]) : null);
  guarded('adoptable', args => args.length === 0 ? owner().then(id => service.adoptable(id)) : null);
}
