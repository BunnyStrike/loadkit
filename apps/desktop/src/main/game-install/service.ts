import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ManagedGameInstall, ManagedGameInstallApi } from '../../shared/game-install';
import type { GameStorageState } from '../../shared/game-storage';
import type { InstalledGame } from '../../shared/types';
import type { createGogAccountService } from '../gog/account';
import { recoverOrphanedGogLogins, type GogBackendArtifact, type GogProgress, type createGogDownloader } from '../gog/downloader';
import { GOGDL_REVISION, preflightGogInstall } from '../gog/preflight';
import type { GogLibraryState } from '../../shared/gog';
import type { RunnerService, VerifiedContent } from '../runtime/service';
import { builtInRunnerRegistry, type RunnerRegistry } from '../runtime/registry';
import type { InstallationSelection } from '../runtime/records';
import { createGogInstallExecutor, InstallPlanChangedError, rewriteInstallMarker } from './executor';
import { installIdentitySchema, replannable, type openInstallJournal, type InstallIdentity, type InstallJob } from './journal';
import { managedGogRoute, routeForRelease, runnerHost, type ManagedGogRoute } from './route';

const discoverySchema = z.object({
  buildId: z.string().min(1).max(200), folder_name: z.string().min(1).max(255),
  dependencies: z.array(z.string()).max(200), languages: z.array(z.string().regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/)).min(1).max(200),
  size: z.record(z.string(), z.object({ download_size: z.number().int().nonnegative(), disk_size: z.number().int().nonnegative() })),
});
type Journal = Awaited<ReturnType<typeof openInstallJournal>>;
type Downloader = ReturnType<typeof createGogDownloader>;
type Local = Pick<ReturnType<typeof createGogAccountService>, 'getLibrary' | 'acquireInstallLease' | 'recoverLogins'>;
type StorageIdentity = { path: string; anchor: string; device: number };

export interface ManagedGogInstallDependencies {
  runner: RunnerService;
  registry?: RunnerRegistry;
  platform: NodeJS.Platform;
  arch: string;
  locale: string;
  journal: Journal;
  local: Local;
  getSession(): Promise<{ userId: string } | null>;
  getStorage(): Promise<GameStorageState>;
  inspectStorage(path: string, expected?: StorageIdentity): Promise<{ location: GameStorageState['selected']; identity?: StorageIdentity }>;
  ensureBackend(): Promise<GogBackendArtifact>;
  createDownloader(artifact: GogBackendArtifact): Downloader;
  stateRoot: string;
  verifyInstall(job: InstallJob, downloader: Downloader, options: Parameters<Downloader['verify']>[0]): Promise<VerifiedContent>;
  /** `owner` is the Loadkit user the job belongs to, who may not be the one signed in. */
  onChanged?(job: ManagedGameInstall, owner: string): void;
}

function language(languages: string[], locale: string) {
  const exact = languages.find(value => value.toLowerCase() === locale.toLowerCase());
  if (exact) return exact;
  const base = locale.split('-')[0].toLowerCase();
  return languages.find(value => value.split('-')[0].toLowerCase() === base)
    ?? languages.find(value => value.toLowerCase() === 'en-us') ?? languages[0];
}

function request(i: InstallIdentity, route: ManagedGogRoute) {
  return {
    game: { store: 'gog' as const, id: i.gameId, buildId: i.buildId, os: route.contentOs, arch: route.gameArch },
    host: route.release.host, ownership: 'current' as const, backend: { revision: GOGDL_REVISION, available: true },
    runtime: { kind: route.runtime.kind, version: route.runtime.version, configurationHash: route.runtime.configurationHash, available: true, provisionable: route.runtime.kind !== 'native' },
    libraryRoot: i.storage.path, language: i.language,
  };
}

export interface ManagedGogInstallService extends ManagedGameInstallApi {
  installed(loadkitUserId?: string): InstalledGame[];
  /** Every non-canceled job of this owner as the renderer sees it, newest first. */
  views(loadkitUserId?: string): ManagedGameInstall[];
  readyJob(gameId: string, loadkitUserId?: string): InstallJob | undefined;
  /** Clean up after a crash during a build lookup. Run once at startup, before anything refreshes the GOG login. */
  recoverLogins(): Promise<void>;
}

export function createUnavailableManagedGogInstallService(): ManagedGogInstallService {
  const unavailable = async () => { throw new Error('Managed installation history could not be read. Your existing game files were left alone.'); };
  return {
    installed: () => [], views: () => [], readyJob: () => undefined, recoverLogins: async () => {}, get: async () => null,
    start: unavailable, retry: unavailable, cancel: unavailable,
  };
}

export function createManagedGogInstallService(d: ManagedGogInstallDependencies): ManagedGogInstallService {
  const progress = new Map<string, GogProgress>();
  const messages = new Map<string, string>();
  let downloaderPromise: Promise<Downloader> | undefined;
  const registry = d.registry ?? builtInRunnerRegistry;
  let planningTail: Promise<unknown> = Promise.resolve();
  const runs = new Map<string, Promise<ManagedGameInstall>>();
  const planChanged = new Set<string>();
  const route = managedGogRoute(d.platform, d.arch, registry);
  function selectedRoute(job: InstallJob) {
    if (job.recovery) throw new Error(job.recovery.message);
    const release = job.selection && registry.resolve(job.selection.releaseId, job.selection.manifestDigest);
    const host = runnerHost(d.platform, d.arch);
    if (!release || !host || release.host.os !== host.os || release.host.arch !== host.arch)
      throw new Error('The saved runner is unavailable on this host. Restore its supported configuration.');
    d.runner.paths(job); // validates configuration and legacy identity without provisioning
    return routeForRelease(release);
  }
  function recoveryMessage(job: InstallJob): string | undefined {
    if (job.recovery) return job.recovery.message;
    try { selectedRoute(job); return undefined; }
    catch { return 'Restore the saved runner configuration before using this installation.'; }
  }
  async function checkStorage(job: InstallJob) {
    const inspected = await d.inspectStorage(job.identity.storage.path, job.identity.storage);
    if (inspected.location.status !== 'available' || !inspected.identity
      || inspected.identity.path !== job.identity.storage.path || inspected.identity.device !== job.identity.storage.device) throw new Error('The selected game drive is unavailable or has changed.');
  }
  async function validate(job: InstallJob) {
    const selected = selectedRoute(job);
    const { session, library } = await context();
    if (session.userId !== job.identity.loadkitUserId || library.connection?.userId !== job.identity.storeAccountId
      || !library.games.some(game => game.appId === job.identity.gameId)) throw new Error('Installation belongs to another account or library.');
    await checkStorage(job); await d.runner.inspectHost(job.selection!);
    return selected;
  }
  function engine() {
    if (!downloaderPromise) downloaderPromise = d.ensureBackend().then(d.createDownloader).catch(error => { downloaderPromise = undefined; throw error; });
    return downloaderPromise;
  }
  // Backend bytes are only prepared when an authorized operation first needs the downloader.
  const lazyDownloader: Downloader = {
    discover: async (...args) => (await engine()).discover(...args),
    info: async (...args) => (await engine()).info(...args),
    download: async (...args) => (await engine()).download(...args),
    verify: async (...args) => (await engine()).verify(...args),
    recover: async (...args) => (await engine()).recover(...args),
  };
  const view = (job: InstallJob): ManagedGameInstall => {
    const p = progress.get(job.id), recovery = recoveryMessage(job);
    return { id: job.id, store: 'gog', gameId: job.identity.gameId, name: job.identity.name,
      state: recovery ? 'recovery-needed' : job.state, installDir: job.identity.installDir,
      progress: job.state === 'ready' ? { writtenBytes: p?.totalBytes ?? 1, totalBytes: p?.totalBytes ?? 1, percent: 100 }
        : p ? { ...p, percent: Math.min(100, Math.max(0, Math.round(p.writtenBytes / p.totalBytes * 100))) } : null,
      ...(recovery ? { message: recovery }
        : messages.get(job.id) ? { message: messages.get(job.id) } : {}),
    };
  };
  // Renderer lifetime and event delivery must never decide whether a disk mutation succeeds.
  const emit = (job: InstallJob) => { try { d.onChanged?.(view(job), job.identity.loadkitUserId); } catch { /* observer only */ } };
  async function context() {
    const session = await d.getSession();
    if (!session) throw new Error('Sign in to your Loadkit account before installing a game.');
    const library = await d.local.getLibrary() as GogLibraryState;
    if (!library.connection || library.connection.status !== 'ready')
      throw new Error('Connect GOG on this device before installing a game.');
    return { session, library };
  }
  type Save = Parameters<typeof recoverOrphanedGogLogins>[3];
  async function recoverOrphans(accountId: string | null, save: Save) {
    const damaged = d.journal.listRecoveries();
    // A damaged row may own any of the folders, so without its id nothing can be called an orphan.
    if (damaged.some(row => !row.id)) return;
    await recoverOrphanedGogLogins(d.stateRoot, new Set([...d.journal.list(), ...damaged].map(job => job.id!)), accountId, save);
  }
  const executor = createGogInstallExecutor({
    journal: d.journal, downloader: lazyDownloader, withMutation: d.runner.processes.withMutation,
    authorize: async (job, signal) => {
      const selected = await validate(job);
      const lease = await d.local.acquireInstallLease(job.identity.loadkitUserId, job.identity.storeAccountId, job.identity.gameId, signal,
        save => lazyDownloader.recover(job.id, job.identity.storeAccountId, save));
      try { lease.assertCurrent(); await checkStorage(job); signal.throwIfAborted(); }
      catch (error) { lease.release(); throw error; }
      return { ...lease, request: request(job.identity, selected), runtimeProfile: job.identity.runtimeProfile };
    },
    verifyAndConfigure: async (job, options, lease) => {
      const content = await d.verifyInstall(job, lazyDownloader, options);
      lease.assertCurrent(); await checkStorage(job); options.signal.throwIfAborted();
      messages.set(job.id, 'Preparing the selected runner. First setup may require a large download.'); emit(job);
      const launch = await d.runner.prepareInstallation(job, content, options.signal);
      lease.assertCurrent(); options.signal.throwIfAborted();
      const facts = await d.runner.inspectInstallation({ ...job, launch });
      if (facts.integrity !== 'intact' || facts.dependencyStatus === 'drifted') throw new Error('The selected runner could not be verified.');
      if (facts.dependencyStatus === 'resolved' && facts.instanceId) await d.journal.finalizeSelection(job.id, job.attempt, facts.instanceId);
      return launch;
    },
    changed: emit,
    progress: (id, value) => { progress.set(id, value); const job = d.journal.list().find(candidate => candidate.id === id); if (job) emit(job); },
  });
  async function run(job: InstallJob) {
    const existing = runs.get(job.id);
    if (existing) return existing;
    const operation = (async () => {
      emit(job);
      try {
        const finished = await executor.start(job.id, job.identity.loadkitUserId);
        messages.delete(job.id); emit(finished); return view(finished);
      } catch (error) {
        // Remember for this process that only a fresh plan can help; the next Start or Retry re-plans.
        if (error instanceof InstallPlanChangedError) planChanged.add(job.id);
        messages.set(job.id, error instanceof Error ? error.message : 'The installation could not finish.');
        const failed = d.journal.list().find(candidate => candidate.id === job.id) ?? job;
        emit(failed);
        throw error;
      }
    })();
    runs.set(job.id, operation);
    void operation.finally(() => { if (runs.get(job.id) === operation) runs.delete(job.id); }).catch(() => {});
    return operation;
  }
  async function findForCurrentUser(gameId: string) {
    const session = await d.getSession();
    if (!session) return null;
    return d.journal.list().filter(job => job.identity.loadkitUserId === session.userId && job.identity.gameId === gameId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }
  function serializePlanning<T>(action: () => Promise<T>): Promise<T> {
    const result = planningTail.then(action);
    planningTail = result.catch(() => {});
    return result;
  }
  /** Resolve the current GOG build into a fresh identity for one route, then commit it while the
   * install lease is still held. `commit` returning null means "nothing written". */
  async function discover(gameId: string, planRoute: ManagedGogRoute, hostSelection: (operationId: string) => InstallationSelection,
    commit: (identity: InstallIdentity) => Promise<InstallJob | null>): Promise<InstallJob | null> {
    const { session, library } = await context();
    const owned = library.games.find(game => game.appId === gameId);
    if (!owned) throw new Error('Refresh your GOG library before installing this game.');
    const storage = await d.getStorage();
    const inspected = await d.inspectStorage(storage.selected.path);
    if (inspected.location.status !== 'available' || !inspected.identity)
      throw new Error('Choose an available game folder in Settings before installing.');
    const operationId = randomUUID();
    const stop = new AbortController();
    await d.runner.inspectHost(hostSelection(operationId));
    const lease = await d.local.acquireInstallLease(session.userId, library.connection!.userId, gameId, stop.signal,
      save => recoverOrphans(library.connection!.userId, save));
    try {
      lease.assertCurrent();
      const currentStorage = await d.inspectStorage(inspected.identity.path, inspected.identity);
      if (currentStorage.location.status !== 'available') throw new Error('The selected game drive has changed.');
      const current = await engine();
      lease.assertCurrent();
      const raw = await current.discover({ jobId: operationId,
        request: { gameId, host: { os: planRoute.hostOs }, contentOs: planRoute.contentOs, libraryRoot: inspected.identity.path }, credentials: lease.credentials,
        signal: stop.signal, saveCredentials: lease.saveCredentials });
      lease.assertCurrent();
      const rechecked = await d.inspectStorage(inspected.identity.path, inspected.identity);
      if (rechecked.location.status !== 'available') throw new Error('The selected game drive has changed.');
      const info = discoverySchema.parse(raw);
      const selectedLanguage = language(info.languages, d.locale);
      const native = planRoute.runtime.kind === 'native';
      const installRequest = {
        game: { store: 'gog' as const, id: gameId, buildId: info.buildId, os: planRoute.contentOs, arch: planRoute.gameArch },
        host: { os: planRoute.hostOs, arch: d.arch as 'x64' | 'arm64' }, ownership: 'current' as const,
        backend: { revision: GOGDL_REVISION, available: true },
        runtime: native ? { kind: 'native' as const, available: true, provisionable: false }
          : { kind: 'proton' as const, version: planRoute.runtime.version, configurationHash: planRoute.runtime.configurationHash,
            available: false, provisionable: true },
        libraryRoot: inspected.identity.path, language: selectedLanguage,
      };
      const installPlan = preflightGogInstall(installRequest, info);
      const provisionableRuntime = installPlan.status === 'setup-required'
        && installPlan.requirements.length === 1 && installPlan.requirements[0] === 'install-runtime';
      if ((installPlan.status !== 'ready' && !provisionableRuntime) || !installPlan.target)
        throw new Error(installPlan.requirements.includes('install-dependencies')
          ? 'This game needs extra components that Loadkit cannot install yet.'
          : `This GOG build is not ready for managed installation on this ${planRoute.hostOs === 'linux' ? 'Linux system' : 'Mac'}.`);
      lease.assertCurrent();
      return await commit({
        loadkitUserId: session.userId, store: 'gog', storeAccountId: library.connection!.userId,
        gameId, name: owned.name, buildId: installPlan.target.buildId,
        contentPlatform: installPlan.target.contentPlatform, language: installPlan.target.language,
        installDir: installPlan.target.installDir, storage: inspected.identity,
        backendRevision: GOGDL_REVISION, runtimeProfile: planRoute.runtime.profile,
      });
    } finally {
      lease.release();
      await rm(join(d.stateRoot, operationId), { recursive: true, force: true });
    }
  }
  async function planNew(gameId: string): Promise<InstallJob> {
    if (!route) throw new Error('Managed GOG installation currently supports Apple Silicon Macs and x64 Linux systems.');
    const fresh = route;
    const created = await discover(gameId, fresh, id => d.runner.selectionFor(id, fresh.release),
      identity => d.journal.create(identity, id => d.runner.selectionFor(id, fresh.release)));
    return created!;
  }
  /** Cheap, local evidence that a stopped job's saved plan can never resume as saved. */
  async function planIsStale(job: InstallJob) {
    if (planChanged.has(job.id) || job.identity.backendRevision !== GOGDL_REVISION) return true;
    const library = await d.local.getLibrary().catch(() => null) as GogLibraryState | null;
    return library?.connection?.status === 'ready' && library.connection.userId !== job.identity.storeAccountId;
  }
  /** Re-plan only a stopped job whose plan provably no longer applies; anything that can resume as saved
   * (and every queued, running or ready job) is returned untouched. Callers hold the planning queue. */
  async function replanIfStale(job: InstallJob): Promise<InstallJob> {
    if (job.recovery || runs.has(job.id) || !replannable.has(job.state) || !await planIsStale(job)) return job;
    // Rediscover on the job's pinned runner route, keeping its selection and runtime profile.
    const pinned = selectedRoute(job);
    const replanned = await discover(job.identity.gameId, pinned, () => job.selection!, async fresh => {
      const identity = installIdentitySchema.parse({ ...fresh, runtimeProfile: job.identity.runtimeProfile });
      if (identity.installDir !== job.identity.installDir) return null;
      // Marker first: if the journal write fails, the same job can still re-plan its own folder next time.
      await rewriteInstallMarker(job, identity);
      return d.journal.replan(job.id, job.attempt, identity);
    });
    planChanged.delete(job.id); messages.delete(job.id);
    // The game now resolves to another folder: plan a new job there and leave the old one and its files alone.
    return replanned ?? planNew(job.identity.gameId);
  }
  async function plan(gameId: string): Promise<InstallJob> {
    const existing = await findForCurrentUser(gameId);
    return existing ? replanIfStale(existing) : planNew(gameId);
  }
  const service: ManagedGogInstallService = {
    recoverLogins: () => d.local.recoverLogins(recoverOrphans),
    views(loadkitUserId?: string): ManagedGameInstall[] {
      if (!loadkitUserId) return [];
      return d.journal.list().filter(job => job.identity.loadkitUserId === loadkitUserId && job.state !== 'canceled')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(view);
    },
    installed(loadkitUserId?: string): InstalledGame[] {
      if (!loadkitUserId) return [];
      return d.journal.list().filter(job => job.identity.loadkitUserId === loadkitUserId && job.state === 'ready' && job.launch && !recoveryMessage(job)).map(job => ({
        appId: job.identity.gameId, name: job.identity.name, installDir: job.identity.installDir, store: 'gog' as const,
      }));
    },
    readyJob(gameId: string, loadkitUserId?: string) {
      if (!loadkitUserId) return undefined;
      return d.journal.list().find(job => job.identity.loadkitUserId === loadkitUserId
        && job.identity.gameId === gameId && job.state === 'ready' && !!job.launch && !recoveryMessage(job));
    },
    async get(gameId: string) {
      if (!/^\d+$/.test(gameId)) throw new Error('Invalid GOG game.');
      const job = await findForCurrentUser(gameId);
      if (job) return view(job);
      const session = await d.getSession();
      const damaged = d.journal.listRecoveries().find(row => row.gameId === gameId && row.loadkitUserId === session?.userId);
      return damaged ? { id: '', store: 'gog', gameId, name: damaged.name ?? 'GOG game', state: 'recovery-needed', installDir: '', progress: null, message: damaged.message } : null;
    },
    async start(gameId: string) {
      if (!/^\d+$/.test(gameId)) throw new Error('Invalid GOG game.');
      const job = await serializePlanning(() => plan(gameId));
      selectedRoute(job);
      return job.state === 'ready' ? view(job) : run(job);
    },
    async retry(jobId: string) {
      const { session } = await context();
      const job = d.journal.list().find(candidate => candidate.id === jobId && candidate.identity.loadkitUserId === session.userId);
      if (!job) throw new Error('Installation not found for this account.');
      selectedRoute(job);
      if (job.state === 'ready') return view(job);
      const planned = await serializePlanning(async () => {
        const latest = d.journal.list().find(candidate => candidate.id === jobId && candidate.identity.loadkitUserId === session.userId);
        if (!latest) throw new Error('Installation not found for this account.');
        return replanIfStale(latest);
      });
      return planned.state === 'ready' ? view(planned) : run(planned);
    },
    async cancel(jobId: string) {
      const { session } = await context();
      const job = d.journal.list().find(candidate => candidate.id === jobId && candidate.identity.loadkitUserId === session.userId);
      if (!job) throw new Error('Installation not found for this account.');
      selectedRoute(job);
      await executor.cancel(job.id);
      const stopped = d.journal.list().find(candidate => candidate.id === job.id);
      if (stopped) emit(stopped);
    },
  };
  return service;
}
