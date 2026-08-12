import type { UpdateStatus } from '../../shared/types';
import type { UpdaterLoggerLike } from '../diagnostics/logger';
import { nextStatus, justUpdatedVersion, type UpdaterEvent } from './state';

export const FEED_URL = 'https://dl.getloadkit.com/releases';

/** The slice of electron-updater's autoUpdater we actually use, declared structurally so
 *  this module is testable without Electron - same approach as createSteamService. */
export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  /** electron-updater's own logging sink. Declared here so the assignment ordering below is
   *  enforced by this module rather than by a comment at a distant call site.
   *
   *  Typed as loosely as the library types it (`Logger | null`, with an OPTIONAL `debug`) so the
   *  real `autoUpdater` still satisfies this interface structurally - a required `debug` would
   *  make the real object unassignable. `initUpdater` only ever WRITES a full
   *  `UpdaterLoggerLike` here; it never reads it back. */
  logger: Partial<UpdaterLoggerLike> | null;
  setFeedURL(options: { provider: 'generic'; url: string }): void;
  on(event: string, listener: (...args: any[]) => void): void;
  checkForUpdates(): Promise<unknown>;
}

export interface UpdaterDeps {
  autoUpdater: AutoUpdaterLike;
  /** Attached to `autoUpdater.logger` as this function's FIRST statement - see below. */
  logger: UpdaterLoggerLike;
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
  // FIRST STATEMENT, deliberately, and the reason `logger` is a dependency at all: this
  // function's last synchronous statement is autoUpdater.checkForUpdates(), and
  // electron-updater's checkForUpdates() opens with a SYNCHRONOUS
  // this._logger.info("Checking for update") before it ever reaches an await. Attach the
  // logger any later - including one statement after this call, from the caller - and that
  // one line is lost. It is the line that matters most: when a check hangs before its first
  // await resolves (a DNS/network stall - the literal 2026-08-11 failure), it is the only
  // evidence a check was attempted at all. Owning the assignment here makes the ordering
  // impossible to get wrong from outside; `updater/index.test.ts` pins it with a fake whose
  // checkForUpdates logs synchronously.
  deps.autoUpdater.logger = deps.logger;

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
