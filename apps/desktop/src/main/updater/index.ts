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
  /** Injected so `lastCheck.at` is assertable in a test. */
  now(): string;
  /** Telemetry's record of what the last update did (src/main/telemetry/last-update.ts). Optional:
   *  the updater must keep working with no telemetry wired at all. Only called when an update was
   *  actually in flight (`lastAvailable !== null`) — a plain offline/failed check with nothing ever
   *  seen available is not an update failure and records nothing. */
  recordUpdate?(e: { to: string | null; result: 'ok' | 'failed' }): void;
}

/** What the last update check actually did.
 *
 *  This exists because a broken updater was, until 2026-08-28, COMPLETELY UNDIAGNOSABLE. The only
 *  sink for `deps.log` is the diagnostics ingest endpoint, and `LOADKIT_DIAGNOSTICS_TOKEN` is
 *  deliberately unset until an operator mints one — so on the Steam Machine every updater log line
 *  went nowhere and there was no way to tell "checked and failed" from "never checked at all".
 *  That is exactly where the 2026-08-28 hardware investigation stalled.
 *
 *  Deliberately NOT surfaced in the TopBar. `UpdateStatus` has no error variant on purpose — an
 *  offline device must look completely normal, and nagging someone about their network is not this
 *  app's job. Settings is different: the user went there to ask. */
export interface LastCheck {
  state: 'never' | 'checking' | 'ok' | 'failed';
  /** ISO timestamp of the last state change. */
  at?: string;
  /** Why it failed, for a human reading Settings. Never shown when the check succeeded. */
  detail?: string;
}

export interface UpdaterHandle {
  getStatus(): UpdateStatus;
  getLastCheck(): LastCheck;
}

/** A short, human-readable reason. Settings shows this to a person, not a log parser, so it is
 *  trimmed and capped — a full stack trace in a settings row helps nobody. */
function describeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const one = raw.split('\n')[0].trim();
  return one.length > 140 ? `${one.slice(0, 137)}...` : one;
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
  let lastCheck: LastCheck = { state: 'never' };
  let lastAvailable: string | null = null;
  const mark = (state: LastCheck['state'], detail?: string): void => {
    lastCheck = detail === undefined
      ? { state, at: deps.now() }
      : { state, at: deps.now(), detail };
  };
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

  autoUpdater.on('update-available', (info: { version: string }) => {
    lastAvailable = info.version;
    mark('ok');
    apply(canApply
      ? { type: 'available', version: info.version }
      : { type: 'manual-only', version: info.version });
  });
  autoUpdater.on('update-not-available', () => {
    mark('ok');
    apply({ type: 'not-available' });
  });
  autoUpdater.on('update-downloaded', (info: { version: string }) => {
    deps.recordUpdate?.({ to: info.version, result: 'ok' });
    apply({ type: 'downloaded', version: info.version });
  });
  autoUpdater.on('error', (err: unknown) => {
    deps.log('[loadkit] update failed', err);
    mark('failed', describeError(err));
    // An offline device where no update was ever seen available is not an update failure —
    // only record when one was actually in flight.
    if (lastAvailable !== null) deps.recordUpdate?.({ to: lastAvailable, result: 'failed' });
    apply({ type: 'error' });
  });

  // `checking` is marked BEFORE the call, not after: electron-updater's checkForUpdates() can hang
  // before its first await ever resolves (a DNS/network stall — the literal 2026-08-11 failure,
  // and the suspected 2026-08-28 one). A check that never returns must still leave evidence that
  // it was attempted, or Settings shows "never" and lies.
  mark('checking');
  autoUpdater.checkForUpdates().catch((err: unknown) => {
    deps.log('[loadkit] update check failed', err);
    mark('failed', describeError(err));
    // Same rule as the 'error' handler: a plain failed check (e.g. offline, never having seen
    // an available version) is not an update failure.
    if (lastAvailable !== null) deps.recordUpdate?.({ to: lastAvailable, result: 'failed' });
    apply({ type: 'error' });
  });

  return { getStatus: () => status, getLastCheck: () => lastCheck };
}
