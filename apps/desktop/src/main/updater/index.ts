import type { InstallUpdateResult, UpdateStatus } from '../../shared/types';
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
  setFeedURL(options: { provider: 'generic'; url: string; channel?: string }): void;
  allowDowngrade: boolean;
  /** electron-updater asks this about the feed it just read, right before it compares versions. */
  isUpdateSupported: (info: any) => boolean | Promise<boolean>;
  /** And then whether this install is in the share that gets it. */
  isUserWithinRollout: (info: any) => boolean | Promise<boolean>;
  on(event: string, listener: (...args: any[]) => void): void;
  checkForUpdates(): Promise<unknown>;
  /** electron-updater: install the downloaded update and quit. `isSilent` skips the platform's
   *  install UI; `isForceRunAfter` makes electron-updater spawn the NEW binary itself — which is
   *  exactly what must NOT happen when Steam launched us (see installNow below). */
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface UpdaterDeps {
  autoUpdater: AutoUpdaterLike;
  /** Attached to `autoUpdater.logger` as this function's FIRST statement - see below. */
  logger: UpdaterLoggerLike;
  platform: NodeJS.Platform;
  /** macOS only: is this build Developer ID signed by Loadkit's team? Squirrel.Mac only applies
   *  an update whose signature matches the running app's, so an unsigned (or ad-hoc) build must
   *  never download. See `isLoadkitSignedMacApp`. Ignored off macOS. */
  macSigned?: boolean;
  /** The update feed. Defaults to FEED_URL; main lets LOADKIT_UPDATE_FEED_URL override it so an
   *  update can be tested against a local feed. Squirrel.Mac still refuses anything not signed
   *  by the same team, so a different feed cannot install foreign code on macOS. */
  feedUrl?: string;
  /** Read the beta feed, which gets every build, instead of the stable one. */
  beta?: boolean;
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
  /** The Steam app id to relaunch through, or null to let electron-updater start the AppImage itself. Decides HOW "Restart to
   *  update" relaunches. It comes from steam/relaunch-target.ts: Steam's `SteamAppId`, except for a Loadkit started from a mod's
   *  tile, which relaunches through Loadkit's own tile (or directly), never the mod's. */
  steamAppId?: string | null;
  /** Effect, right before electron-updater's own relaunch: make the environment it inherits right for a direct start (a start
   *  from a mod's tile drops that tile's ids, see adoptRelaunchEnv). */
  beforeSelfRelaunch?(): void;
  /** Effect: ask Steam to relaunch us after we exit (src/main/steam/relaunch.ts). Returns whether
   *  the request was scheduled. Required when `steamAppId` is set. */
  scheduleSteamRelaunch?(appId: string): boolean;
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
  /** "Restart to update" — see InstallUpdateResult in shared/types.ts. Never throws. */
  installNow(): InstallUpdateResult;
}

/** A short, human-readable reason. Settings shows this to a person, not a log parser, so it is
 *  trimmed and capped — a full stack trace in a settings row helps nobody. */
/** `codesign -dvv` output (stderr) of the running .app (plain -dv has no Authority lines): Developer ID signed by Loadkit's team.
 *  Ad-hoc and unsigned builds print `TeamIdentifier=not set` or fail. */
export const LOADKIT_TEAM_ID = 'V6FYX6K2TV';
export function isLoadkitSignedMacApp(codesignOutput: string): boolean {
  return new RegExp(`^TeamIdentifier=${LOADKIT_TEAM_ID}$`, 'm').test(codesignOutput)
    && /^Authority=Developer ID Application: /m.test(codesignOutput);
}

/** Whether the feed withdrew the running version (release:rollback). `withdrawn` lists such versions with spaces between them.
 *  They are named one by one on purpose: a rule like "go back when the feed is older" would also downgrade test builds and
 *  betas that are ahead of their feed. */
export function isWithdrawn(info: { withdrawn?: unknown }, current: string): boolean {
  return typeof info.withdrawn === 'string' && info.withdrawn.split(' ').includes(current);
}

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
  // signature and refuses. Unsigned: check, tell the user, never download.
  const canApply = deps.platform !== 'darwin' || deps.macSigned === true;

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
  // In the feed options, not through `autoUpdater.channel`: that setter also turns allowDowngrade on.
  autoUpdater.setFeedURL({ provider: 'generic', url: deps.feedUrl || FEED_URL, ...(deps.beta ? { channel: 'beta' } : {}) });
  autoUpdater.allowDowngrade = false;
  const isSupported = autoUpdater.isUpdateSupported;
  autoUpdater.isUpdateSupported = (info) => {
    autoUpdater.allowDowngrade = isWithdrawn(info, deps.currentVersion);
    return isSupported(info);
  };
  // A withdrawn version doesn't wait for its turn either, but a paused build (share 0) is for nobody.
  const isInShare = autoUpdater.isUserWithinRollout;
  autoUpdater.isUserWithinRollout = (info) => (isWithdrawn(info, deps.currentVersion) && Number(info.stagingPercentage ?? 100) > 0) || isInShare(info);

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
  autoUpdater.on('download-progress', (p: { percent?: number }) => {
    // Only meaningful while we know what is downloading; `lastAvailable` is set by
    // 'update-available', which always precedes progress. A tick with no percent is dropped.
    if (lastAvailable === null || typeof p.percent !== 'number') return;
    apply({ type: 'progress', version: lastAvailable, percent: p.percent });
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

  // "Restart to update". Two ways back into the app, chosen by who launched us:
  //  - Steam did (Game Mode shortcut): quit-and-install with NO self-relaunch, and have Steam
  //    start us again. electron-updater's own relaunch would come up outside Steam — no window
  //    in Game Mode, no controller (measured on the Steam Machine, 2026-09-04/05). Ordered
  //    relaunch-first on purpose: the detached relauncher only fires after a delay, and if
  //    quitAndInstall then throws we report `failed` and the app keeps running — Steam's
  //    rungameid on a still-running app is a harmless "bring to front".
  //  - Anything else: electron-updater's silent install with its own relaunch.
  // A failure leaves everything exactly as before the press: still `ready`, still applying on
  // quit. This is a courtesy button, and a courtesy that can wedge a couch app is worse than none.
  const installNow = (): InstallUpdateResult => {
    if (status.kind !== 'ready') return { kind: 'not-ready' };
    const steamAppId = deps.steamAppId ?? null;
    try {
      if (steamAppId !== null) {
        const scheduled = deps.scheduleSteamRelaunch?.(steamAppId) ?? false;
        if (!scheduled) deps.log('[loadkit] could not schedule the Steam relaunch; the update will still apply, relaunch Loadkit from Steam');
        autoUpdater.quitAndInstall(true, false);
        return { kind: 'installing', via: 'steam' };
      }
      deps.beforeSelfRelaunch?.();
      autoUpdater.quitAndInstall(true, true);
      return { kind: 'installing', via: 'self' };
    } catch (err) {
      deps.log('[loadkit] install-now failed; the update will apply on quit', err);
      return { kind: 'failed', detail: describeError(err) };
    }
  };
  return { getStatus: () => status, getLastCheck: () => lastCheck, installNow };
}
