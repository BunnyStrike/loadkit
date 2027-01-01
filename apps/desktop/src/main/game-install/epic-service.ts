import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { lstat } from 'node:fs/promises';
import type { ManagedGameInstall } from '../../shared/game-install';
import type { GameStorageState } from '../../shared/game-storage';
import type { InstalledGame } from '../../shared/types';
import { createEpicLocalService } from '../epic/account';
import { findHeroicInstall, heroicIsRunning, type HeroicInstall } from '../epic/heroic-adoption';
import { LEGENDARY_REVISION } from '../epic/legendary-artifact';
import { LegendaryError, type LegendaryBackend, type LegendaryLease, type LegendaryOptions } from '../epic/legendary';
import type { LegendaryInfo } from '../epic/legendary-contract';
import { heroicConfigRoots } from '../epic/library-scan';
import { epicAppId } from '../epic/provider';
import { GogError } from '../gog/provider';
import { FALLBACK_SAVE_FOLDERS, resolveSaveFolder } from '../epic/save-locations';
import { migrateSaves } from '../epic/save-migration';
import { saveFingerprint } from '../epic/save-fingerprint';
import type { EpicCloudSaveState } from './epic-launch';
import { ContentChangedError, verifyEpicInstall } from '../epic/verify-install';
import { builtInRunnerRegistry, type RunnerRegistry } from '../runtime/registry';
import type { RunnerService } from '../runtime/service';
import { claimAdoptedFolder, createInstallExecutor, InstallPlanChangedError, rewriteInstallMarker, type FetchStep, type StoreLease } from './executor';
import type { InstallIdentity, InstallJob, InstallJournal, ManagedLaunch } from './journal';
import { replannable } from './journal';
import { managedRoute, routeForRelease, runnerHost, type ManagedRoute } from './route';
import type { ManagedGogInstallDependencies } from './service';

type EpicLocal = Pick<ReturnType<typeof createEpicLocalService>, 'getLibrary' | 'acquireInstallLease'>;
type Progress = { writtenBytes: number; totalBytes: number };
/** `reimport`: re-register files Heroic already moved to Epic's latest build. `repair-update`: repair to the latest build. */
type Mode = 'download' | 'adopt' | 'update' | 'repair' | 'repair-update' | 'reimport';
type Hold = 'remote-newer';

const GIB = 1024 ** 3;
const UPDATE_CHECK_MS = 60 * 60_000;
const UPLOAD_RETRY_MS = 5 * 60_000;
const NO_BUILD = 'Epic has no Windows build of this game for Loadkit.';
const UNSUPPORTED_HOST = 'Managed Epic installs need an x64 Linux system.';

/** Fixed, user-safe text only: never backend output or raw filesystem errors. */
export class EpicInstallError extends Error {
  constructor(message: string) { super(message); this.name = 'EpicInstallError'; }
}
/** Same recovery as the shared plan-changed error, with Epic wording. */
class EpicPlanChangedError extends InstallPlanChangedError {
  constructor() {
    super();
    this.message = 'This game or its Epic account changed since the install was planned. Start the installation again to update the install plan.';
  }
}

export interface ManagedEpicInstallService {
  get(appName: string): Promise<ManagedGameInstall | null>;
  start(appName: string): Promise<ManagedGameInstall>;
  adopt(appName: string): Promise<ManagedGameInstall>;
  retry(jobId: string): Promise<ManagedGameInstall>;
  cancel(jobId: string): Promise<void>;
  update(jobId: string): Promise<ManagedGameInstall>;
  repair(jobId: string): Promise<ManagedGameInstall>;
  resolveCloud(jobId: string, choice: 'keep-local' | 'use-cloud'): Promise<ManagedGameInstall>;
  /** Refresh the installed-version evidence for a ready job. Call before every launch. `unknown`: Loadkit's Epic
   *  component is unavailable (e.g. first run offline), so nothing could be checked and nothing is marked. */
  checkContent(jobId: string): Promise<'ok' | 'changed' | 'unknown'>;
  /** The last evidence this process saw for a job, if any. */
  cachedContent(jobId: string): 'ok' | 'changed' | undefined;
  /** Cancel background Epic checks and wait for their lease to be released. Call before taking the Epic lease to launch. */
  quiesce(): Promise<void>;
  installed(loadkitUserId?: string): InstalledGame[];
  /** Every non-canceled job of this owner as the renderer sees it, newest first. */
  views(loadkitUserId?: string): ManagedGameInstall[];
  readyJob(appName: string, loadkitUserId?: string): InstallJob | undefined;
  /** Any managed job for this app and owner except a canceled one (held, recovering, failed, running...). */
  hasJob(appName: string, loadkitUserId?: string): boolean;
  adoptable(loadkitUserId?: string): Promise<{ appName: string; title: string }[]>;
  /** Persisted per-job cloud-save memory used by managed launches. */
  cloudSaves: EpicCloudSaveState;
}

export interface ManagedEpicInstallDependencies {
  runner: RunnerService;
  registry?: RunnerRegistry;
  platform: NodeJS.Platform;
  arch: string;
  locale: string;
  journal: InstallJournal;
  local: EpicLocal;
  getSession(): Promise<{ userId: string } | null>;
  /** Offline owner: the stored Epic account's Loadkit user bound to this session token (read-only views only). */
  resolveOwner?(): Promise<string | null>;
  getStorage(): Promise<GameStorageState>;
  inspectStorage: ManagedGogInstallDependencies['inspectStorage'];
  backend(): Promise<LegendaryBackend>;
  heroic: Parameters<typeof findHeroicInstall>[0];
  processes: Parameters<typeof heroicIsRunning>[0];
  /** Paths only Loadkit's own processes carry (its pinned Legendary): never mistaken for Heroic. */
  ownProcessPaths?: string[];
  /** Absolute; holds cloud-holds.json. */
  stateRoot: string;
  now?(): number;
  /** `owner` is the Loadkit user the job belongs to, who may not be the one signed in. */
  onChanged?(job: ManagedGameInstall, owner: string): void;
}

interface EpicLease extends StoreLease {
  legendary: LegendaryLease;
  runtimeProfile: string;
}

function baseLanguage(locale: string) {
  const base = locale.split(/[-_]/)[0].toLowerCase();
  return /^[a-z]{2,3}$/.test(base) ? base : 'en';
}
function folderName(title: string, appName: string) {
  const cleaned = title.replace(/[^A-Za-z0-9 ._()-]/g, '').trim().replace(/[. ]+$/, '').slice(0, 200).trim();
  return /^[A-Za-z0-9][A-Za-z0-9 ._()-]*$/.test(cleaned) && !cleaned.includes('..') ? cleaned : appName;
}

/** The game's cloud-save folder inside its Wine prefix, or null when unknown. */
export function epicSavePath(info: LegendaryInfo, job: InstallJob, launch: ManagedLaunch): string | null {
  if (launch.kind !== 'umu') return null;
  const template = info.game.cloud_save_folder || FALLBACK_SAVE_FOLDERS[job.identity.gameId]?.[0];
  if (!template) return null;
  return resolveSaveFolder(template, { userDir: join(launch.prefixPath, 'drive_c', 'users', 'steamuser'),
    installDir: job.identity.installDir, accountId: job.identity.storeAccountId });
}

/** Stand-in when the Epic install journal cannot be read: nothing launches from it and mutations explain why. */
export function createUnavailableManagedEpicInstallService(): ManagedEpicInstallService {
  const unavailable = async (): Promise<never> => {
    throw new EpicInstallError('Managed Epic installation history could not be read. Your existing game files were left alone.');
  };
  return {
    get: async () => null, start: unavailable, adopt: unavailable, retry: unavailable, cancel: unavailable, update: unavailable,
    repair: unavailable, resolveCloud: unavailable, checkContent: async () => 'changed', cachedContent: () => 'changed', quiesce: async () => {},
    installed: () => [], views: () => [], readyJob: () => undefined, hasJob: () => false, adoptable: async () => [],
    cloudSaves: { baseline: () => null, synced: unavailable, hold: unavailable, uploadPending: () => false, markUploadPending: unavailable,
      fingerprint: unavailable },
  };
}

export function createManagedEpicInstallService(d: ManagedEpicInstallDependencies): ManagedEpicInstallService {
  const registry = d.registry ?? builtInRunnerRegistry;
  const now = d.now ?? Date.now;
  const route = (() => {
    const found = managedRoute(d.platform, d.arch, registry);
    return found && found.hostOs === 'linux' && found.contentOs === 'windows' ? found : null;
  })();
  const progress = new Map<string, Progress>();
  const messages = new Map<string, string>();
  /** Cloud wording is per process and replaced on every verification; the saves wording is also persisted. */
  const cloudNotes = new Map<string, string>();
  const savesNotes = new Map<string, string>();
  const modes = new Map<string, Mode>();
  const content = new Map<string, 'ok' | 'changed'>();
  const updates = new Map<string, { checkedAt: number; version?: string }>();
  const runs = new Map<string, Promise<ManagedGameInstall>>();
  const planChanged = new Set<string>();
  let ownedApps: Set<string> | null = null;
  let planningTail: Promise<unknown> = Promise.resolve();

  // ---- persisted side files (atomic, 0600; missing or corrupt means empty) --------------------
  function persisted<T>(name: string, accept: (value: unknown) => T | null) {
    const file = join(d.stateRoot, name);
    let map: Map<string, T> | undefined;
    const load = () => {
      if (map) return map;
      map = new Map();
      try {
        const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
          for (const [id, value] of Object.entries(parsed)) { const ok = accept(value); if (ok !== null) map.set(id, ok); }
      } catch { /* missing or corrupt means empty */ }
      return map;
    };
    let tail: Promise<unknown> = Promise.resolve();
    /** Saves queue behind each other, so an older snapshot can never land after a newer one. */
    const save = () => { const result = tail.then(write); tail = result.catch(() => {}); return result; };
    async function write() {
      if (!isAbsolute(d.stateRoot)) throw new EpicInstallError('Could not save Epic install details.');
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await mkdir(d.stateRoot, { recursive: true, mode: 0o700 });
        await writeFile(temp, JSON.stringify(Object.fromEntries(load())), { mode: 0o600, flag: 'wx' });
        await chmod(temp, 0o600);
        await rename(temp, file);
      } catch { throw new EpicInstallError('Could not save Epic install details.'); }
      finally { await rm(temp, { force: true }).catch(() => {}); }
    }
    return { load, save };
  }
  const holdStore = persisted<Hold>('cloud-holds.json', v => v === 'remote-newer' ? v : null);
  const loadHolds = holdStore.load;
  async function setHold(id: string, value: Hold | null) {
    const map = loadHolds();
    if ((map.get(id) ?? null) === value) return;
    if (value) map.set(id, value); else map.delete(id);
    await holdStore.save();
  }
  /** What Heroic had when Loadkit took the game over, so a later Heroic update is noticed. */
  interface Adoption { heroicVersion: string; savesMigrated: boolean; note?: string; completed?: boolean }
  const adoptionStore = persisted<Adoption>('adoptions.json', v => {
    const o = v as Partial<Adoption> | null;
    return o && typeof o === 'object' && typeof o.heroicVersion === 'string' && typeof o.savesMigrated === 'boolean'
      ? { heroicVersion: o.heroicVersion, savesMigrated: o.savesMigrated, ...(typeof o.note === 'string' ? { note: o.note } : {}), ...(o.completed === true ? { completed: true } : {}) } : null;
  });
  const adoptions = adoptionStore.load;
  async function setAdoption(id: string, patch: Partial<Adoption>) {
    const current = adoptions().get(id);
    if (!current && patch.heroicVersion === undefined) return;
    adoptions().set(id, { heroicVersion: '', savesMigrated: false, ...current, ...patch });
    await adoptionStore.save();
  }
  /** Why the last attempt failed, when only Repair can fix it: Retry would re-run the same failing path. */
  type RepairOnly = 'verify' | 'content-changed';
  const failureStore = persisted<RepairOnly>('failures.json', v => v === 'verify' || v === 'content-changed' ? v : null);
  async function setFailure(id: string, value: RepairOnly | null) {
    const map = failureStore.load();
    if ((map.get(id) ?? null) === value) return;
    if (value) map.set(id, value); else map.delete(id);
    await failureStore.save();
  }
  const repairOnly = (error: unknown): RepairOnly | null => error instanceof ContentChangedError ? 'content-changed'
    : error instanceof LegendaryError && error.code === 'verify' ? 'verify' : null;
  /** This device's save fingerprint after the last successful cloud sync, and whether an upload is still owed. */
  interface CloudSync { baseline?: string; uploadPending?: true }
  const cloudSyncStore = persisted<CloudSync>('cloud-sync.json', v => {
    const o = v as CloudSync | null;
    if (!o || typeof o !== 'object') return null;
    return { ...(typeof o.baseline === 'string' && o.baseline.length <= 200 ? { baseline: o.baseline } : {}), ...(o.uploadPending === true ? { uploadPending: true as const } : {}) };
  });
  async function setCloudSync(id: string, next: CloudSync) {
    const map = cloudSyncStore.load();
    if (JSON.stringify(map.get(id) ?? {}) === JSON.stringify(next)) return;
    if (next.baseline === undefined && !next.uploadPending) map.delete(id); else map.set(id, next);
    await cloudSyncStore.save();
  }
  /** After any confirmed sync this device and the cloud agree, so nothing is owed any more. */
  async function recordSynced(id: string, savePath: string, _kind: 'same' | 'download' | 'upload') {
    const { fingerprint } = await saveFingerprint(savePath);
    await setCloudSync(id, { baseline: fingerprint });
  }
  const uploadConfirmed = (status: string) => status === 'local-newer' || status === 'same' || status === 'none';
  const UPLOAD_PENDING = 'Your latest save has not reached Epic cloud yet. Loadkit will upload it when Epic is reachable.';
  const noteOf = (id: string) => [savesNotes.get(id) ?? adoptions().get(id)?.note, cloudNotes.get(id),
    cloudSyncStore.load().get(id)?.uploadPending ? UPLOAD_PENDING : undefined].filter(Boolean).join(' ') || undefined;
  async function setSavesNote(id: string, note: string) { savesNotes.set(id, note); if (adoptions().has(id)) await setAdoption(id, { note }); }
  const isAdopted = (job: InstallJob) => job.identity.store === 'epic' && job.identity.origin === 'adopted';
  const activeStates = new Set(['preflight', 'adopting', 'downloading', 'verifying', 'configuring']);
  const installRunning = () => runs.size > 0 || d.journal.list().some(job => activeStates.has(job.state));
  const HEROIC_BUSY = 'Close the game in Heroic before Loadkit takes it over.';
  const heroicBusy = (install: Pick<HeroicInstall, 'installPath' | 'appName'>, extra: string[] = []) =>
    heroicIsRunning(d.processes, install, { exclude: [...extra, ...(d.ownProcessPaths ?? [])] });
  function assertHeroicIdle(job: InstallJob) {
    // Loadkit's own running game touches the same folder, but it is not Heroic's to close.
    if (d.runner.processes.isLaunched?.(job.id)) throw new EpicInstallError('Quit the game before updating or repairing it.');
    let prefix: string[] = [];
    try { prefix = [d.runner.paths(job).prefixPath]; } catch { /* no runner paths: nothing of Loadkit's to exclude */ }
    if (heroicBusy({ installPath: job.identity.installDir, appName: job.identity.gameId }, prefix)) throw new EpicInstallError(HEROIC_BUSY);
  }
  const BUSY = 'Epic is busy with another operation. Try again in a moment.';
  const isBusy = (error: unknown) => error instanceof GogError && error.code === 'busy';

  // ---- route, recovery, view ---------------------------------------------------------------
  async function mutating() { requireRoute(); await quiesce(); }
  function requireRoute(): ManagedRoute {
    if (!route) throw new EpicInstallError(UNSUPPORTED_HOST);
    return route;
  }
  function selectedRoute(job: InstallJob) {
    if (job.recovery) throw new EpicInstallError(job.recovery.message);
    const release = job.selection && registry.resolve(job.selection.releaseId, job.selection.manifestDigest);
    const host = runnerHost(d.platform, d.arch);
    if (!release || !host || release.host.os !== host.os || release.host.arch !== host.arch)
      throw new EpicInstallError('The saved runner is unavailable on this host. Restore its supported configuration.');
    try { d.runner.paths(job); } catch { throw new EpicInstallError('The saved runner is unavailable on this host. Restore its supported configuration.'); }
    return routeForRelease(release);
  }
  function recoveryMessage(job: InstallJob): string | undefined {
    if (job.recovery) return job.recovery.message;
    if (content.get(job.id) === 'changed') return new ContentChangedError().message;
    try { selectedRoute(job); return undefined; }
    catch { return 'Restore the saved runner configuration before using this installation.'; }
  }
  const view = (job: InstallJob): ManagedGameInstall => {
    const p = progress.get(job.id), recovery = recoveryMessage(job), hold = loadHolds().get(job.id), update = updates.get(job.id)?.version;
    const message = recovery ?? messages.get(job.id) ?? noteOf(job.id);
    return { id: job.id, store: 'epic', gameId: job.identity.gameId, name: job.identity.name,
      state: recovery ? 'recovery-needed' : job.state, installDir: job.identity.installDir,
      progress: job.state === 'ready' ? { writtenBytes: p?.totalBytes ?? 1, totalBytes: p?.totalBytes ?? 1, percent: 100 }
        : p ? { ...p, percent: Math.min(100, Math.max(0, Math.round(p.writtenBytes / p.totalBytes * 100))) } : null,
      ...(job.identity.store === 'epic' ? { origin: job.identity.origin } : {}),
      ...(hold ? { cloud: hold } : {}),
      ...(job.state === 'ready' && !recovery && update && update !== job.identity.buildId ? { updateAvailable: update } : {}),
      ...(message ? { message } : {}),
    };
  };
  // Renderer lifetime and event delivery must never decide whether a disk mutation succeeds.
  const emit = (job: InstallJob) => { try { d.onChanged?.(view(job), job.identity.loadkitUserId); } catch { /* observer only */ } };
  const fresh = (id: string) => d.journal.list().find(job => job.id === id);

  // ---- account context ---------------------------------------------------------------------
  async function context() {
    const session = await d.getSession();
    if (!session) throw new EpicInstallError('Sign in to your Loadkit account before installing a game.');
    const library = await d.local.getLibrary();
    if (!library.connection || library.connection.status !== 'ready')
      throw new EpicInstallError('Connect Epic on this device before installing a game.');
    ownedApps = new Set(library.games.map(game => game.appId));
    return { session, library, connection: library.connection };
  }
  async function checkStorage(job: InstallJob) {
    const inspected = await d.inspectStorage(job.identity.storage.path, job.identity.storage);
    if (inspected.location.status !== 'available' || !inspected.identity
      || inspected.identity.path !== job.identity.storage.path || inspected.identity.device !== job.identity.storage.device)
      throw new EpicInstallError('The selected game drive is unavailable or has changed.');
    return inspected.location;
  }
  async function validate(job: InstallJob) {
    const selected = selectedRoute(job);
    const { session, connection, library } = await context();
    if (session.userId !== job.identity.loadkitUserId || connection.userId !== job.identity.storeAccountId
      || !library.games.some(game => game.appId === job.identity.gameId)) throw new EpicInstallError('Installation belongs to another account or library.');
    await checkStorage(job); await d.runner.inspectHost(job.selection!);
    return selected;
  }
  type InnerLease = Awaited<ReturnType<EpicLocal['acquireInstallLease']>>;
  function legendaryLease(inner: InnerLease, username: string): LegendaryLease {
    return {
      get credentials() { return inner.credentials; },
      displayName: username,
      saveCredentials: async credentials => { inner.assertCurrent(); await inner.saveCredentials(credentials); inner.credentials = credentials; },
    };
  }
  /** Short-lived lease for metadata reads outside the executor (info, cloud saves). */
  async function withLease<T>(owner: string, accountId: string, username: string, app: string, signal: AbortSignal,
    action: (backend: LegendaryBackend, options: LegendaryOptions) => Promise<T>): Promise<T> {
    let inner: InnerLease;
    try { inner = await d.local.acquireInstallLease(owner, accountId, app, signal); }
    catch (error) { throw new EpicInstallError(isBusy(error) ? BUSY : 'Epic is busy or the account changed. Try again in a moment.'); }
    try {
      inner.assertCurrent();
      const backend = await d.backend();
      const result = await action(backend, { lease: legendaryLease(inner, username), signal });
      inner.assertCurrent();
      return result;
    } finally { inner.release(); }
  }
  const optionsFor = (job: InstallJob, lease: EpicLease, signal: AbortSignal): LegendaryOptions => ({
    lease: lease.legendary, signal,
    progress: value => { signal.throwIfAborted(); lease.assertCurrent(); progress.set(job.id, value); const current = fresh(job.id); if (current) emit(current); },
  });
  const modeOf = (job: InstallJob): Mode => modes.get(job.id) ?? (job.identity.store === 'epic' && job.identity.origin === 'adopted' ? 'adopt' : 'download');

  // ---- cloud saves -------------------------------------------------------------------------
  const savePathFor = epicSavePath;
  function heroicFor(job: InstallJob): HeroicInstall | null {
    const found = findHeroicInstall(d.heroic, job.identity.gameId);
    return found && found.installPath === job.identity.installDir ? found : null;
  }
  /** Copy Heroic saves once. A collision or failure stops the adoption: cloud steps never run after it. */
  async function migrate(job: InstallJob, info: LegendaryInfo, launch: ManagedLaunch) {
    if (job.identity.store !== 'epic' || job.identity.origin !== 'adopted' || launch.kind !== 'umu') return;
    if (adoptions().get(job.id)?.savesMigrated) return;
    const heroic = heroicFor(job);
    if (!heroic?.prefix) { await setSavesNote(job.id, 'No Heroic Wine prefix was found, so no saves were copied.'); await setAdoption(job.id, { savesMigrated: true }); return; }
    // Spec 3a: Epic's folder AND the researched fallbacks (Epic's metadata can name a folder the game no longer uses).
    const templates = [...new Set([info.game.cloud_save_folder, ...(FALLBACK_SAVE_FOLDERS[job.identity.gameId] ?? [])]
      .filter((template): template is string => !!template))];
    let result: Awaited<ReturnType<typeof migrateSaves>>;
    try {
      result = await migrateSaves({ templates, sourcePrefix: heroic.prefix, targetPrefix: launch.prefixPath,
        installDir: job.identity.installDir, accountId: job.identity.storeAccountId });
    } catch { throw new EpicInstallError('Heroic saves could not be copied. Your Heroic files were left alone. Retry to try again.'); }
    if (result.status === 'collision')
      throw new EpicInstallError(`Loadkit found files that would be overwritten at ${result.path}. Heroic saves were not copied; move those files and retry.`);
    if (result.status === 'copied') {
      const files = result.copied.reduce((sum, item) => sum + item.files, 0);
      await setSavesNote(job.id, `Copied ${files} save file${files === 1 ? '' : 's'} from Heroic.`);
    } else await setSavesNote(job.id, `No Heroic saves were found to copy. Checked: ${result.checked.length ? result.checked.join(', ') : 'no known save folders'}.`);
    await setAdoption(job.id, { savesMigrated: true });
  }
  async function syncCloud(job: InstallJob, info: LegendaryInfo, launch: ManagedLaunch, backend: LegendaryBackend, o: LegendaryOptions) {
    await setHold(job.id, null);
    cloudNotes.delete(job.id);
    if (!info.game.cloud_saves_supported) return;
    const savePath = savePathFor(info, job, launch);
    const add = async (text: string) => { cloudNotes.set(job.id, text); };
    if (!savePath) { await add('Epic cloud saves were skipped because the save folder is unknown.'); return; }
    const status = await backend.syncSaves(job.identity.gameId, savePath, 'report', o);
    if (status === 'remote-newer') {
      // Nothing local to lose: just take the cloud save. Otherwise the player chooses.
      const local = await saveFingerprint(savePath).catch(() => null);
      if (local?.files === 0) {
        await backend.syncSaves(job.identity.gameId, savePath, 'download', o);
        await recordSynced(job.id, savePath, 'download').catch(() => { /* the next launch asks again */ });
      } else await setHold(job.id, 'remote-newer');
    } else if (status === 'same' || status === 'none') await recordSynced(job.id, savePath, 'same').catch(() => { /* the next launch asks again */ });
    // Never upload at install time: the first upload happens after a play session.
    else if (status === 'local-newer') await add('Your local save is newer than Epic cloud; it will upload after you play.');
    // No baseline is recorded, so the first online launch asks before it can touch these saves.
    else if (status === 'unknown') await add('Epic cloud saves could not be checked.');
  }

  // ---- executor ----------------------------------------------------------------------------
  const executor = createInstallExecutor<EpicLease>({
    journal: d.journal, withMutation: d.runner.processes.withMutation, changed: emit,
    safeError: error => error instanceof LegendaryError || error instanceof ContentChangedError
      || error instanceof InstallPlanChangedError || error instanceof EpicInstallError,
    cancelledError: () => new LegendaryError('cancelled'),
    steps: {
      async authorize(job, signal) {
        const selected = await validate(job);
        const { connection } = await context();
        let inner: InnerLease;
        try { inner = await d.local.acquireInstallLease(job.identity.loadkitUserId, job.identity.storeAccountId, job.identity.gameId, signal); }
        catch (error) { throw isBusy(error) ? new EpicInstallError(BUSY) : error; }
        try { inner.assertCurrent(); signal.throwIfAborted(); }
        catch (error) { inner.release(); throw error; }
        return { assertCurrent: () => inner.assertCurrent(), release: () => inner.release(),
          legendary: legendaryLease(inner, connection.username), runtimeProfile: selected.runtime.profile };
      },
      checkPlan(job, lease) {
        if (lease.legendary.credentials.userId !== job.identity.storeAccountId || job.identity.backendRevision !== LEGENDARY_REVISION
          || lease.runtimeProfile !== job.identity.runtimeProfile) throw new EpicPlanChangedError();
      },
      // Legendary rewrites its session file from the lease on every call, so there is no crash-left state to restore.
      recover: async () => {},
      async requiredBytes(job, lease, signal) {
        const mode = modeOf(job);
        // Adoption has no folder to prepare yet (the claim creates the marker); its space check is in the fetch step.
        if (mode === 'adopt' || mode === 'repair' || mode === 'repair-update' || mode === 'reimport') return null;
        const info = await (await d.backend()).info(job.identity.gameId, optionsFor(job, lease, signal));
        signal.throwIfAborted(); lease.assertCurrent();
        if (!info.manifest) throw new EpicInstallError(NO_BUILD);
        if (info.manifest.build_version !== job.identity.buildId) throw new EpicPlanChangedError();
        const { disk_size, download_size } = info.manifest;
        const total = mode === 'update' ? download_size + GIB : disk_size + download_size + GIB;
        if (!Number.isSafeInteger(total)) throw new EpicInstallError('Game download size is invalid.');
        return total;
      },
      fetch: (job): FetchStep<EpicLease> => {
        const app = job.identity.gameId, mode = modeOf(job);
        if (mode === 'adopt') return { state: 'adopting', run: async (current, lease, signal) => {
          // Adoption skips folder preparation, so prove Heroic is idle and the drive is there before touching the folder.
          assertHeroicIdle(current);
          const location = await checkStorage(current); signal.throwIfAborted(); lease.assertCurrent();
          const backend = await d.backend(), o = optionsFor(current, lease, signal);
          const outdated = adoptions().get(current.id)?.heroicVersion !== current.identity.buildId;
          if (outdated) {
            const info = await backend.info(app, o);
            signal.throwIfAborted(); lease.assertCurrent();
            if (!info.manifest) throw new EpicInstallError(NO_BUILD);
            if (info.manifest.build_version !== current.identity.buildId) throw new EpicPlanChangedError();
            if (location.freeBytes !== null && location.freeBytes < info.manifest.download_size + GIB)
              throw new EpicInstallError('Not enough free space on the selected game drive.');
          }
          await claimAdoptedFolder(current);
          signal.throwIfAborted(); lease.assertCurrent();
          await backend.importGame(app, current.identity.installDir, o);
          // Import can log a refusal and still exit cleanly, so prove Epic recorded this folder.
          const record = await backend.installedRecord(current.identity.storeAccountId, app);
          if (!record || record.install_path !== current.identity.installDir)
            throw new EpicInstallError('Epic could not recognise the game files in this folder.');
          // A first import records the newest build, so plain repair brings older Heroic files up to it in place.
          // Import is a no-op once a record exists (a retried or replanned adoption): plain repair would then restore
          // that older recorded build, so move the record and the files to the latest build instead.
          if (record.version !== current.identity.buildId) await backend.repairAndUpdate(app, o);
          else if (outdated) await backend.repair(app, o);
        } };
        // Every write path into an adopted folder proves Heroic is idle immediately before writing.
        const idle = (current: InstallJob) => { if (isAdopted(current)) assertHeroicIdle(current); };
        if (mode === 'update') return { state: 'downloading', run: async (current, lease, signal) => {
          idle(current);
          await (await d.backend()).update(app, optionsFor(current, lease, signal)); } };
        if (mode === 'repair') return { state: 'downloading', run: async (current, lease, signal) => {
          idle(current);
          await (await d.backend()).repair(app, optionsFor(current, lease, signal)); } };
        if (mode === 'repair-update') return { state: 'downloading', run: async (current, lease, signal) => {
          idle(current);
          await (await d.backend()).repairAndUpdate(app, optionsFor(current, lease, signal)); } };
        if (mode === 'reimport') return { state: 'adopting', run: async (current, lease, signal) => {
          // Drops only Loadkit's own Legendary record (its private config dir); Heroic's files and records are untouched.
          idle(current);
          const backend = await d.backend(), o = optionsFor(current, lease, signal);
          await backend.uninstallKeepFiles(app, o);
          signal.throwIfAborted(); lease.assertCurrent(); idle(current);
          await backend.importGame(app, current.identity.installDir, o);
          const record = await backend.installedRecord(current.identity.storeAccountId, app);
          if (!record || record.install_path !== current.identity.installDir)
            throw new EpicInstallError('Epic could not recognise the game files in this folder.');
          if (record.version !== current.identity.buildId) await backend.repairAndUpdate(app, o);
        } };
        return { state: 'downloading', run: async (current, lease, signal) => {
          await (await d.backend()).install(app, current.identity.storage.path, basename(current.identity.installDir), optionsFor(current, lease, signal)); } };
      },
      async verifyAndConfigure(job, lease, signal) {
        const backend = await d.backend(), o = optionsFor(job, lease, signal), app = job.identity.gameId;
        await backend.verify(app, o);
        signal.throwIfAborted(); lease.assertCurrent();
        const verified = await verifyEpicInstall(job, await backend.installedRecord(job.identity.storeAccountId, app));
        lease.assertCurrent(); await checkStorage(job); signal.throwIfAborted();
        messages.set(job.id, 'Preparing the selected runner. First setup may require a large download.'); emit(job);
        const launch = await d.runner.prepareInstallation(job, verified, signal);
        lease.assertCurrent(); signal.throwIfAborted();
        const facts = await d.runner.inspectInstallation({ ...job, launch });
        if (facts.integrity !== 'intact' || facts.dependencyStatus === 'drifted') throw new EpicInstallError('The selected runner could not be verified.');
        if (facts.dependencyStatus === 'resolved' && facts.instanceId) await d.journal.finalizeSelection(job.id, job.attempt, facts.instanceId);
        const info = await backend.info(app, o);
        await migrate(job, info, launch);
        await syncCloud(job, info, launch, backend, o);
        content.set(job.id, 'ok');
        // Heroic's version when Loadkit last proved the files: a later change there means Heroic touched them.
        if (isAdopted(job)) {
          const heroicNow = heroicFor(job)?.version;
          await setAdoption(job.id, { completed: true, ...(heroicNow ? { heroicVersion: heroicNow } : {}) });
        }
        return launch;
      },
    },
  });
  async function run(job: InstallJob, mode: Mode) {
    const existing = runs.get(job.id);
    if (existing) return existing;
    modes.set(job.id, mode);
    const operation = (async () => {
      emit(job);
      try {
        const finished = await executor.start(job.id, job.identity.loadkitUserId);
        await setFailure(job.id, null).catch(() => { /* a stale entry only routes the next Retry through Repair */ });
        messages.delete(job.id); updates.delete(job.id); content.set(job.id, 'ok'); emit(finished); return view(finished);
      } catch (error) {
        if (error instanceof InstallPlanChangedError) planChanged.add(job.id);
        const kind = repairOnly(error);
        if (kind) await setFailure(job.id, kind).catch(() => { /* Repair stays offered on the page either way */ });
        messages.set(job.id, error instanceof Error ? error.message : 'The installation could not finish.');
        emit(fresh(job.id) ?? job);
        throw error;
      }
    })();
    runs.set(job.id, operation);
    void operation.finally(() => { if (runs.get(job.id) === operation) runs.delete(job.id); }).catch(() => {});
    return operation;
  }
  /** A saved Legendary record at this folder means the files already exist: finish with an update-only pass. */
  async function classify(job: InstallJob): Promise<Mode> {
    const record = await (await d.backend()).installedRecord(job.identity.storeAccountId, job.identity.gameId);
    const recorded = !!record && record.install_path === job.identity.installDir;
    if (isAdopted(job)) {
      // Until adoption has completed once, always re-import (and repair): Epic's record may name a build the files never reached.
      // After that, a record on another build means an update was begun later: finish it as an update.
      if (!adoptions().get(job.id)?.completed) return 'adopt';
      return !recorded || record!.version === job.identity.buildId ? 'adopt' : 'update';
    }
    return recorded ? 'update' : 'download';
  }

  // ---- planning ----------------------------------------------------------------------------
  function serializePlanning<T>(action: () => Promise<T>): Promise<T> {
    const result = planningTail.then(action);
    planningTail = result.catch(() => {});
    return result;
  }
  /** Read-only views follow the managed launch: the live session, else the stored-account owner. */
  async function viewOwner(): Promise<string | undefined> {
    const session = await d.getSession().catch(() => null);
    if (session) return session.userId;
    return (await d.resolveOwner?.().catch(() => null)) ?? undefined;
  }
  async function findForCurrentUser(app: string, ownerId?: string) {
    const userId = ownerId ?? (await d.getSession())?.userId;
    if (!userId) return null;
    return d.journal.list().filter(job => job.identity.loadkitUserId === userId && job.identity.gameId === app)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }
  function validApp(app: string) {
    if (typeof app !== 'string' || !epicAppId.safeParse(app).success) throw new EpicInstallError('Invalid Epic game.');
    return app;
  }
  async function newIdentity(base: { session: { userId: string }; accountId: string; app: string; name: string; buildId: string; installDir: string;
    storage: NonNullable<Awaited<ReturnType<typeof d.inspectStorage>>['identity']>; origin: 'download' | 'adopted'; route: ManagedRoute }): Promise<InstallIdentity> {
    return { loadkitUserId: base.session.userId, store: 'epic', storeAccountId: base.accountId, gameId: base.app,
      name: base.name.slice(0, 200), buildId: base.buildId, contentPlatform: 'windows', language: baseLanguage(d.locale),
      installDir: base.installDir, storage: base.storage, backendRevision: LEGENDARY_REVISION,
      runtimeProfile: base.route.runtime.profile, origin: base.origin };
  }
  async function planDownload(app: string): Promise<InstallJob> {
    const planRoute = requireRoute();
    const { session, library, connection } = await context();
    const owned = library.games.find(game => game.appId === app);
    if (!owned) throw new EpicInstallError('Refresh your Epic library before installing this game.');
    const storage = await d.getStorage();
    const inspected = await d.inspectStorage(storage.selected.path);
    if (inspected.location.status !== 'available' || !inspected.identity)
      throw new EpicInstallError('Choose an available game folder in Settings before installing.');
    await d.runner.inspectHost(d.runner.selectionFor(randomUUID(), planRoute.release));
    const stop = new AbortController();
    const info = await withLease(session.userId, connection.userId, connection.username, app, stop.signal, (backend, o) => backend.info(app, o));
    if (!info.manifest) throw new EpicInstallError(NO_BUILD);
    const folder = folderName(info.game.title, app);
    const current = await d.inspectStorage(inspected.identity.path, inspected.identity);
    if (current.location.status !== 'available') throw new EpicInstallError('The selected game drive has changed.');
    const identity = await newIdentity({ session, accountId: connection.userId, app, name: owned.name, buildId: info.manifest.build_version,
      installDir: join(inspected.identity.path, folder), storage: inspected.identity, origin: 'download', route: planRoute });
    return d.journal.create(identity, id => d.runner.selectionFor(id, planRoute.release));
  }
  async function planAdopt(app: string): Promise<InstallJob> {
    const planRoute = requireRoute();
    const { session, library, connection } = await context();
    const owned = library.games.find(game => game.appId === app);
    if (!owned) throw new EpicInstallError('Refresh your Epic library before installing this game.');
    const heroic = findHeroicInstall(d.heroic, app);
    if (!heroic) throw new EpicInstallError('This game is not installed in Heroic.');
    if (heroicBusy(heroic)) throw new EpicInstallError(HEROIC_BUSY);
    if (!isAbsolute(heroic.installPath) || resolve(heroic.installPath) !== heroic.installPath)
      throw new EpicInstallError('The Heroic game folder could not be used.');
    const inspected = await d.inspectStorage(dirname(heroic.installPath));
    if (inspected.location.status !== 'available' || !inspected.identity)
      throw new EpicInstallError('The Heroic game folder is on a drive that is not available.');
    await d.runner.inspectHost(d.runner.selectionFor(randomUUID(), planRoute.release));
    // Epic's import records the newest build, so the job is planned for that build.
    const stop = new AbortController();
    const info = await withLease(session.userId, connection.userId, connection.username, app, stop.signal, (backend, o) => backend.info(app, o));
    if (!info.manifest) throw new EpicInstallError(NO_BUILD);
    const identity = await newIdentity({ session, accountId: connection.userId, app, name: owned.name, buildId: info.manifest.build_version,
      installDir: heroic.installPath, storage: inspected.identity, origin: 'adopted', route: planRoute });
    const job = await d.journal.create(identity, id => d.runner.selectionFor(id, planRoute.release));
    await setAdoption(job.id, { heroicVersion: heroic.version, savesMigrated: false });
    return job;
  }
  /** Re-plan only a stopped download job whose plan can never resume as saved. Callers hold the planning queue. */
  async function replanIfStale(job: InstallJob): Promise<InstallJob> {
    if (job.recovery || runs.has(job.id) || !replannable.has(job.state)) return job;
    const stale = planChanged.has(job.id) || job.identity.backendRevision !== LEGENDARY_REVISION;
    // An unfinished adoption may be many builds behind by the time it is retried: look before running.
    const unfinishedAdoption = isAdopted(job) && !adoptions().get(job.id)?.completed;
    if (!stale && !unfinishedAdoption) return job;
    const pinned = selectedRoute(job);
    const { session, connection } = await context();
    if (job.identity.store !== 'epic' || connection.userId !== job.identity.storeAccountId) return job;
    const stop = new AbortController();
    const info = await withLease(session.userId, connection.userId, connection.username, job.identity.gameId, stop.signal,
      (backend, o) => backend.info(job.identity.gameId, o));
    if (!info.manifest) throw new EpicInstallError(NO_BUILD);
    const buildId = info.manifest.build_version;
    if (!stale && buildId === job.identity.buildId) return job;
    const identity = { ...job.identity, buildId, backendRevision: LEGENDARY_REVISION, runtimeProfile: pinned.runtime.profile } as InstallIdentity;
    await rewriteMarkerIfPresent(job, identity);
    const replanned = await d.journal.replan(job.id, job.attempt, identity);
    planChanged.delete(job.id); messages.delete(job.id);
    return replanned;
  }
  /** An adopted folder that failed before the claim has no marker yet; there is nothing to rewrite. */
  async function rewriteMarkerIfPresent(job: InstallJob, identity: InstallIdentity) {
    try { await lstat(join(job.identity.installDir, '.loadkit-install.json')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    await rewriteInstallMarker(job, identity);
  }
  async function begin(job: InstallJob, forced?: Mode): Promise<ManagedGameInstall> {
    selectedRoute(job);
    if (job.state === 'ready') return view(job);
    return run(job, forced ?? await classify(job));
  }
  function owned(jobId: string, userId: string) {
    const job = d.journal.list().find(candidate => candidate.id === jobId && candidate.identity.loadkitUserId === userId);
    if (!job) throw new EpicInstallError('Installation not found for this account.');
    return job;
  }

  // ---- content and update checks -------------------------------------------------------------
  /** 'changed' means the job must not launch: the installed build differs, or the job is held in any recovery state. */
  async function checkContent(jobId: string): Promise<'ok' | 'changed' | 'unknown'> {
    const job = fresh(jobId);
    if (!job || job.state !== 'ready') return 'ok';
    if (job.recovery) return 'changed';
    let backend: LegendaryBackend;
    // An unavailable component says nothing about the game's files: never report them as changed outside Loadkit.
    try { backend = await d.backend(); } catch { return 'unknown'; }
    let record: Awaited<ReturnType<LegendaryBackend['installedRecord']>>;
    try { record = await backend.installedRecord(job.identity.storeAccountId, job.identity.gameId); }
    catch { content.set(jobId, 'changed'); return 'changed'; }
    // An unreadable record blocks launch for now but is not persisted: it may be transient.
    if (!record) { content.set(jobId, 'changed'); return 'changed'; }
    // Heroic never writes Loadkit's record, so an update made in Heroic shows only in Heroic's own installed.json.
    // Without a saved baseline (adoptions.json lost) the only honest baseline is the planned build.
    const heroicNow = isAdopted(job) ? findHeroicInstall(d.heroic, job.identity.gameId)?.version : undefined;
    const baseline = adoptions().get(jobId)?.heroicVersion ?? job.identity.buildId;
    const heroicMoved = !!heroicNow && heroicNow !== baseline;
    if (record.version === job.identity.buildId && !heroicMoved) { content.set(jobId, 'ok'); return 'ok'; }
    content.set(jobId, 'changed');
    try { await d.journal.markRecovery(job.id, job.attempt, { code: 'content-changed', message: new ContentChangedError().message }); }
    catch { /* the job changed underneath; the next check sees the new state */ }
    const marked = fresh(jobId); if (marked) emit(marked);
    return 'changed';
  }
  /** Update checks hold the single Epic lease, so any real operation stops or waits them out first. */
  const background = new Set<{ stop: AbortController; done: Promise<void>; spawned?: boolean }>();
  const BACKGROUND_GRACE_MS = 30_000;
  /**
   * Stop background checks that have not started Legendary yet, and WAIT for the ones that have: every Legendary
   * call refreshes the Epic session, and killing it mid-refresh can lose the rotated token (forcing a reconnect).
   * Bounded, in case a call or the lease never answers.
   */
  async function quiesce(): Promise<void> {
    const pending = [...background];
    for (const check of pending) if (!check.spawned) check.stop.abort();
    if (!pending.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled(pending.map(check => check.done)),
      new Promise(resolve => { timer = setTimeout(resolve, BACKGROUND_GRACE_MS); })]);
    clearTimeout(timer);
  }
  /** New background checks wait out any install, including one that is queued and about to start. */
  const installPending = () => installRunning() || d.journal.list().some(job => job.state === 'queued');
  function checkForUpdate(job: InstallJob): Promise<void> {
    const seen = updates.get(job.id);
    if (installPending() || (seen && now() - seen.checkedAt < UPDATE_CHECK_MS)) return Promise.resolve();
    updates.set(job.id, { checkedAt: now(), version: seen?.version });
    const stop = new AbortController();
    const entry = { stop, done: Promise.resolve(), spawned: false };
    background.add(entry);
    entry.done = (async () => {
      // Gives up on a lease that never comes; a started Legendary call runs to the end (it has its own timeout).
      const timer = setTimeout(() => { if (!entry.spawned) stop.abort(); }, 20_000);
      try {
        const { session, connection } = await context();
        if (session.userId !== job.identity.loadkitUserId || connection.userId !== job.identity.storeAccountId) return;
        const info = await withLease(session.userId, connection.userId, connection.username, job.identity.gameId, stop.signal,
          (backend, o) => { entry.spawned = true; return backend.info(job.identity.gameId, o); });
        const version = info.manifest?.build_version;
        updates.set(job.id, { checkedAt: now(), version: version && version !== job.identity.buildId ? version : undefined });
      } catch { /* best effort: an offline check never blocks the game page */ }
      finally {
        clearTimeout(timer); background.delete(entry);
        const latest = fresh(job.id); if (latest && latest.state === 'ready') emit(latest);
      }
    })();
    return entry.done;
  }

  /** Epic's current build for this job's game. */
  async function latestBuild(job: InstallJob): Promise<string> {
    const { session, connection } = await context();
    const stop = new AbortController();
    const info = await withLease(session.userId, connection.userId, connection.username, job.identity.gameId, stop.signal,
      (backend, o) => backend.info(job.identity.gameId, o));
    if (!info.manifest) throw new EpicInstallError(NO_BUILD);
    return info.manifest.build_version;
  }
  /**
   * How to repair, and the build the job ends on. Plain repair restores Loadkit's RECORDED build, so it is used only
   * when Heroic has not changed the files since Loadkit last verified them; it never takes them back below Heroic's.
   * Null: nothing is recorded for a downloaded game, so there is nothing to repair; install it again instead.
   */
  async function repairTarget(job: InstallJob): Promise<{ mode: Mode; buildId: string } | null> {
    const record = await (await d.backend()).installedRecord(job.identity.storeAccountId, job.identity.gameId);
    const recorded = record && record.install_path === job.identity.installDir ? record.version : undefined;
    if (!isAdopted(job)) return recorded ? { mode: 'repair', buildId: recorded } : null;
    const heroicNow = heroicFor(job)?.version;
    const baseline = adoptions().get(job.id)?.heroicVersion || job.identity.buildId;
    const heroicMoved = !!heroicNow && heroicNow !== baseline;
    if (recorded && !heroicMoved) return { mode: 'repair', buildId: recorded };
    const latest = await latestBuild(job);
    // Loadkit has no record of these files: import them again (records the latest build; older files are repaired up).
    if (!recorded) return { mode: 'adopt', buildId: latest };
    // Heroic already brought the files to Epic's current build: re-register them there without downloading.
    if (heroicNow === latest) return { mode: 'reimport', buildId: latest };
    return { mode: 'repair-update', buildId: latest };
  }
  /** Repair a ready, content-changed, failed or interrupted job. Callers have quiesced and resolved the owner. */
  async function repairNow(jobId: string, userId: string): Promise<ManagedGameInstall> {
    let job = owned(jobId, userId);
    if (job.recovery && job.recovery.code !== 'content-changed') throw new EpicInstallError(job.recovery.message);
    if (installRunning()) throw new EpicInstallError('Another game installation is already running.');
    if (isAdopted(job)) assertHeroicIdle(job);
    // Keep the exact selection and drop the content-changed hold.
    if (job.recovery) job = await d.journal.adoptSelection(job.id, job.attempt, job.selection!, { finalized: job.selectionFinalized });
    selectedRoute(job);
    const target = await repairTarget(job);
    if (!target) {
      if (job.state === 'ready') throw new EpicInstallError('Epic has no record of this game. Install it again from Loadkit.');
      const planned = await serializePlanning(async () => replanIfStale(owned(jobId, userId)));
      return begin(planned);
    }
    const identity = { ...job.identity, buildId: target.buildId } as InstallIdentity;
    if (job.state === 'ready') {
      await rewriteInstallMarker(job, identity);
      job = await d.journal.beginUpdate(job.id, job.attempt, target.buildId);
    } else if (target.buildId !== job.identity.buildId) {
      // A stopped update or adoption may plan a build other than the one the repair ends on.
      await rewriteMarkerIfPresent(job, identity);
      job = await d.journal.replan(job.id, job.attempt, identity);
    }
    content.delete(job.id);
    return run(job, target.mode);
  }

  /** An upload owed from an earlier session, retried from the game page while nothing else runs. */
  const uploadTried = new Map<string, number>();
  function retryPendingUpload(job: InstallJob): Promise<void> {
    const last = uploadTried.get(job.id);
    if (!cloudSyncStore.load().get(job.id)?.uploadPending || !job.launch || loadHolds().has(job.id) || installPending()
      || d.runner.processes.isLaunched?.(job.id) || (last !== undefined && now() - last < UPLOAD_RETRY_MS)) return Promise.resolve();
    uploadTried.set(job.id, now());
    const stop = new AbortController();
    const entry = { stop, done: Promise.resolve(), spawned: false };
    background.add(entry);
    entry.done = (async () => {
      try {
        const { session, connection } = await context();
        if (session.userId !== job.identity.loadkitUserId || connection.userId !== job.identity.storeAccountId) return;
        await withLease(session.userId, connection.userId, connection.username, job.identity.gameId, stop.signal, async (backend, o) => {
          entry.spawned = true;
          const info = await backend.info(job.identity.gameId, o);
          const savePath = info.game.cloud_saves_supported ? savePathFor(info, job, job.launch!) : null;
          // The game started meanwhile: its saves are in use; the launch itself uploads afterwards.
          if (!savePath || d.runner.processes.isLaunched?.(job.id)) return;
          // `upload` sends only a newer local save; anything else is not a confirmed sync and stays owed.
          const status = await backend.syncSaves(job.identity.gameId, savePath, 'upload', o);
          if (uploadConfirmed(status)) await recordSynced(job.id, savePath, 'upload');
        });
      } catch { /* best effort: stays pending for the next launch or visit */ }
      finally {
        background.delete(entry);
        const latest = fresh(job.id); if (latest && latest.state === 'ready') emit(latest);
      }
    })();
    return entry.done;
  }

  const service: ManagedEpicInstallService = {
    checkContent, quiesce,
    cachedContent: jobId => content.get(jobId),
    cloudSaves: {
      baseline: job => cloudSyncStore.load().get(job.id)?.baseline ?? null,
      synced: (job, savePath, kind) => recordSynced(job.id, savePath, kind),
      async hold(job) { await setHold(job.id, 'remote-newer'); const latest = fresh(job.id); if (latest) emit(latest); },
      uploadPending: job => !!cloudSyncStore.load().get(job.id)?.uploadPending,
      async markUploadPending(job) {
        await setCloudSync(job.id, { ...cloudSyncStore.load().get(job.id), uploadPending: true });
        const latest = fresh(job.id); if (latest) emit(latest);
      },
      fingerprint: saveFingerprint,
    },
    views(loadkitUserId?: string): ManagedGameInstall[] {
      if (!loadkitUserId) return [];
      return d.journal.list().filter(job => job.identity.loadkitUserId === loadkitUserId && job.state !== 'canceled')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(view);
    },
    installed(loadkitUserId?: string): InstalledGame[] {
      if (!loadkitUserId) return [];
      return d.journal.list().filter(job => job.identity.loadkitUserId === loadkitUserId && job.state === 'ready' && job.launch
        && !recoveryMessage(job) && !loadHolds().has(job.id)).map(job => ({
        appId: job.identity.gameId, name: job.identity.name, installDir: job.identity.installDir, store: 'epic' as const }));
    },
    readyJob(appName: string, loadkitUserId?: string) {
      if (!loadkitUserId) return undefined;
      return d.journal.list().find(job => job.identity.loadkitUserId === loadkitUserId && job.identity.gameId === appName
        && job.state === 'ready' && !!job.launch && !recoveryMessage(job) && !loadHolds().has(job.id));
    },
    hasJob(appName: string, loadkitUserId?: string) {
      return !!loadkitUserId && d.journal.list().some(job => job.identity.loadkitUserId === loadkitUserId && job.identity.gameId === appName && job.state !== 'canceled');
    },
    async adoptable(loadkitUserId?: string) {
      if (!loadkitUserId || !route) return [];
      const library = await d.local.getLibrary().catch(() => null);
      if (!library?.connection || library.connection.status !== 'ready') return [];
      const ownedNow = new Set(library.games.map(game => game.appId));
      ownedApps = ownedNow;
      const taken = new Set(d.journal.list().filter(job => job.identity.loadkitUserId === loadkitUserId).map(job => job.identity.gameId));
      const names = new Set<string>();
      try {
        for (const root of heroicConfigRoots(d.heroic)) {
          const file = join(root, 'legendaryConfig', 'legendary', 'installed.json');
          if (!d.heroic.exists(file)) continue;
          const parsed: unknown = JSON.parse(d.heroic.readFile(file));
          if (typeof parsed === 'object' && parsed !== null) for (const key of Object.keys(parsed)) names.add(key);
        }
      } catch { /* unreadable Heroic state means nothing to adopt */ }
      const result: { appName: string; title: string }[] = [];
      for (const appName of names) {
        if (taken.has(appName) || !ownedNow.has(appName)) continue;
        const found = findHeroicInstall(d.heroic, appName);
        if (found && !heroicBusy(found)) result.push({ appName, title: found.title });
      }
      return result;
    },
    async get(appName: string) {
      validApp(appName);
      const ownerId = await viewOwner();
      let job = await findForCurrentUser(appName, ownerId);
      if (job) {
        if (job.state === 'ready' && !runs.has(job.id)) {
          await checkContent(job.id);
          job = fresh(job.id) ?? job;
          // Never awaited: a slow or busy Epic must not slow the game page or block an install.
          if (!recoveryMessage(job)) { void checkForUpdate(job); void retryPendingUpload(job); }
        }
        return view(job);
      }
      const damaged = ownerId === undefined ? undefined : d.journal.listRecoveries().find(row => row.gameId === appName && row.loadkitUserId === ownerId);
      return damaged ? { id: '', store: 'epic', gameId: appName, name: damaged.name ?? 'Epic game', state: 'recovery-needed', installDir: '', progress: null, message: damaged.message } : null;
    },
    async start(appName: string) {
      validApp(appName); await mutating();
      const job = await serializePlanning(async () => {
        const existing = await findForCurrentUser(appName);
        return existing ? replanIfStale(existing) : planDownload(appName);
      });
      return begin(job, job.identity.store === 'epic' && job.identity.origin === 'download' && job.attempt === 0 ? 'download' : undefined);
    },
    async adopt(appName: string) {
      validApp(appName); await mutating();
      const job = await serializePlanning(async () => {
        const existing = await findForCurrentUser(appName);
        return existing ? replanIfStale(existing) : planAdopt(appName);
      });
      return begin(job, job.identity.store === 'epic' && job.identity.origin === 'adopted' && job.attempt === 0 ? 'adopt' : undefined);
    },
    async retry(jobId: string) {
      await mutating();
      const { session } = await context();
      const current = owned(jobId, session.userId);
      // Damaged or mismatched files fail the same way on every plain retry: only Repair fixes them.
      if (!current.recovery && (current.state === 'failed' || current.state === 'interrupted') && failureStore.load().has(jobId))
        return repairNow(jobId, session.userId);
      const planned = await serializePlanning(async () => replanIfStale(owned(jobId, session.userId)));
      return begin(planned);
    },
    async cancel(jobId: string) {
      await mutating();
      const { session } = await context();
      const job = owned(jobId, session.userId);
      selectedRoute(job);
      await executor.cancel(job.id);
      const stopped = fresh(job.id);
      if (stopped) emit(stopped);
    },
    async update(jobId: string) {
      await mutating();
      const { session, connection } = await context();
      const job = owned(jobId, session.userId);
      selectedRoute(job);
      if (job.state !== 'ready' || runs.has(job.id)) throw new EpicInstallError('Only an installed game can be updated.');
      if (loadHolds().has(job.id)) throw new EpicInstallError('Choose which Epic cloud save to keep before updating.');
      if (installRunning()) throw new EpicInstallError('Another game installation is already running.');
      if (isAdopted(job)) assertHeroicIdle(job);
      if (await checkContent(job.id) === 'changed') throw new EpicInstallError(new ContentChangedError().message);
      const ready = fresh(job.id) ?? job;
      if (ready.recovery) throw new EpicInstallError(new ContentChangedError().message);
      const stop = new AbortController();
      const info = await withLease(session.userId, connection.userId, connection.username, job.identity.gameId, stop.signal,
        (backend, o) => backend.info(job.identity.gameId, o));
      if (!info.manifest) throw new EpicInstallError(NO_BUILD);
      const buildId = info.manifest.build_version;
      if (buildId === ready.identity.buildId) throw new EpicInstallError('This game is already up to date.');
      if (installRunning()) throw new EpicInstallError('Another game installation is already running.');
      // Marker first: if the journal write fails, the folder is still re-markable by the next update.
      await rewriteInstallMarker(ready, { ...ready.identity, buildId } as InstallIdentity);
      const queued = await d.journal.beginUpdate(ready.id, ready.attempt, buildId);
      content.delete(job.id); updates.delete(job.id);
      return run(queued, 'update');
    },
    async repair(jobId: string) {
      await mutating();
      const { session } = await context();
      return repairNow(jobId, session.userId);
    },
    async resolveCloud(jobId: string, choice: 'keep-local' | 'use-cloud') {
      await mutating();
      if (choice !== 'keep-local' && choice !== 'use-cloud') throw new EpicInstallError('Choose which Epic cloud save to keep.');
      const { session, connection } = await context();
      const job = owned(jobId, session.userId);
      selectedRoute(job);
      if (job.state !== 'ready' || !job.launch || !loadHolds().has(job.id)) throw new EpicInstallError('There is no Epic cloud save decision waiting for this game.');
      const stop = new AbortController();
      await withLease(session.userId, connection.userId, connection.username, job.identity.gameId, stop.signal, async (backend, o) => {
        const info = await backend.info(job.identity.gameId, o);
        const savePath = savePathFor(info, job, job.launch!);
        if (!savePath) throw new EpicInstallError('The Epic cloud save folder is unknown.');
        await backend.syncSaves(job.identity.gameId, savePath, choice === 'use-cloud' ? 'download' : 'force-upload', o);
        await recordSynced(job.id, savePath, choice === 'use-cloud' ? 'download' : 'upload').catch(() => { /* the next launch asks again */ });
      });
      await setHold(job.id, null);
      const latest = fresh(job.id) ?? job;
      emit(latest);
      return view(latest);
    },
  };
  return service;
}
