import type { UpdateStatus } from '../../shared/types';
import { nextStatus, justUpdatedVersion, type UpdaterEvent } from './state';

export const FEED_URL = 'https://dl.getloadkit.com/releases';

/** The slice of electron-updater's autoUpdater we actually use, declared structurally so
 *  this module is testable without Electron - same approach as createSteamService. */
export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  setFeedURL(options: { provider: 'generic'; url: string }): void;
  on(event: string, listener: (...args: any[]) => void): void;
  checkForUpdates(): Promise<unknown>;
}

export interface UpdaterDeps {
  autoUpdater: AutoUpdaterLike;
  platform: NodeJS.Platform;
  currentVersion: string;
  readLastSeen(): string | null;
  writeLastSeen(version: string): void;
  emit(status: UpdateStatus): void;
  log(message: string, err?: unknown): void;
}

export interface UpdaterHandle {
  getStatus(): UpdateStatus;
}

export function initUpdater(deps: UpdaterDeps): UpdaterHandle {
  // macOS cannot apply an update to an unsigned build - Squirrel.Mac verifies the code
  // signature and refuses. Check, tell the user, never download.
  const canApply = deps.platform !== 'darwin';

  let status: UpdateStatus = { kind: 'idle' };
  const set = (next: UpdateStatus): void => {
    status = next;
    deps.emit(next);
  };
  const apply = (event: UpdaterEvent): void => set(nextStatus(status, event));

  const updatedTo = justUpdatedVersion(deps.readLastSeen(), deps.currentVersion);
  if (updatedTo) set({ kind: 'just-updated', version: updatedTo });
  deps.writeLastSeen(deps.currentVersion);

  const { autoUpdater } = deps;
  autoUpdater.autoDownload = canApply;
  autoUpdater.autoInstallOnAppQuit = canApply;
  autoUpdater.setFeedURL({ provider: 'generic', url: FEED_URL });

  autoUpdater.on('update-available', (info: { version: string }) =>
    apply(canApply
      ? { type: 'available', version: info.version }
      : { type: 'manual-only', version: info.version }));
  autoUpdater.on('update-not-available', () => apply({ type: 'not-available' }));
  autoUpdater.on('update-downloaded', (info: { version: string }) =>
    apply({ type: 'downloaded', version: info.version }));
  autoUpdater.on('error', (err: unknown) => {
    deps.log('[loadkit] update failed', err);
    apply({ type: 'error' });
  });

  autoUpdater.checkForUpdates().catch((err: unknown) => {
    deps.log('[loadkit] update check failed', err);
    apply({ type: 'error' });
  });

  return { getStatus: () => status };
}
