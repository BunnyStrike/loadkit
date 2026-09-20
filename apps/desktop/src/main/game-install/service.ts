import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ManagedGameInstall, ManagedGameInstallApi } from '../../shared/game-install';
import type { GameStorageState } from '../../shared/game-storage';
import type { InstalledGame } from '../../shared/types';
import type { createGogAccountService } from '../gog/account';
import type { GogBackendArtifact, GogProgress, createGogDownloader } from '../gog/downloader';
import { GOGDL_REVISION, preflightGogInstall } from '../gog/preflight';
import type { GogLibraryState } from '../../shared/gog';
import { UMU_CONFIGURATION_HASH, type ManagedUmuRuntime, type RuntimeProgress } from '../runtime/umu';
import { createGogInstallExecutor } from './executor';
import type { openInstallJournal, InstallIdentity, InstallJob, ManagedLaunch } from './journal';
import { managedGogRoute } from './route';

const discoverySchema = z.object({
  buildId: z.string().min(1).max(200), folder_name: z.string().min(1).max(255),
  dependencies: z.array(z.string()).max(200), languages: z.array(z.string().regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/)).min(1).max(200),
  size: z.record(z.object({ download_size: z.number().int().nonnegative(), disk_size: z.number().int().nonnegative() })),
});
type Journal = Awaited<ReturnType<typeof openInstallJournal>>;
type Downloader = ReturnType<typeof createGogDownloader>;
type Local = Pick<ReturnType<typeof createGogAccountService>, 'getLibrary' | 'acquireInstallLease'>;
type StorageIdentity = { path: string; anchor: string; device: number };

export interface ManagedGogInstallDependencies {
  platform: NodeJS.Platform;
  arch: string;
  locale: string;
  journal: Journal;
  local: Local;
  getSession(): Promise<{ userId: string } | null>;
  getStorage(): Promise<GameStorageState>;
  inspectStorage(path: string): Promise<{ location: GameStorageState['selected']; identity?: StorageIdentity }>;
  ensureBackend(): Promise<GogBackendArtifact>;
  ensureRuntime?(signal: AbortSignal, progress: (value: RuntimeProgress) => void): Promise<ManagedUmuRuntime>;
  createDownloader(artifact: GogBackendArtifact): Downloader;
  stateRoot: string;
  verifyInstall(job: InstallJob, downloader: Downloader, options: Parameters<Downloader['verify']>[0], runtime?: ManagedUmuRuntime): Promise<ManagedLaunch>;
  onChanged?(job: ManagedGameInstall): void;
}

function language(languages: string[], locale: string) {
  const exact = languages.find(value => value.toLowerCase() === locale.toLowerCase());
  if (exact) return exact;
  const base = locale.split('-')[0].toLowerCase();
  return languages.find(value => value.split('-')[0].toLowerCase() === base)
    ?? languages.find(value => value.toLowerCase() === 'en-us') ?? languages[0];
}

function request(i: InstallIdentity, available: boolean) {
  const native = i.runtimeProfile === 'native-arm64';
  return {
    game: { store: 'gog' as const, id: i.gameId, buildId: i.buildId,
      os: native ? 'macos' as const : 'windows' as const, arch: native ? 'arm64' as const : 'x64' as const },
    host: { os: native ? 'macos' as const : 'linux' as const, arch: native ? 'arm64' as const : 'x64' as const }, ownership: 'current' as const,
    backend: { revision: GOGDL_REVISION, available: true },
    runtime: native ? { kind: 'native' as const, available: true, provisionable: false }
      : { kind: 'proton' as const, version: i.runtimeProfile.split('/')[1], configurationHash: UMU_CONFIGURATION_HASH,
          available, provisionable: true },
    libraryRoot: i.storage.path, language: i.language,
  };
}

export interface ManagedGogInstallService extends ManagedGameInstallApi {
  installed(loadkitUserId?: string): InstalledGame[];
  readyJob(gameId: string, loadkitUserId?: string): InstallJob | undefined;
}

export function createUnavailableManagedGogInstallService(): ManagedGogInstallService {
  const unavailable = async () => { throw new Error('Managed installation history could not be read. Your existing game files were left alone.'); };
  return {
    installed: () => [], readyJob: () => undefined, get: async () => null,
    start: unavailable, retry: unavailable, cancel: unavailable,
  };
}

export function createManagedGogInstallService(d: ManagedGogInstallDependencies): ManagedGogInstallService {
  const progress = new Map<string, GogProgress>();
  const messages = new Map<string, string>();
  let executor: ReturnType<typeof createGogInstallExecutor> | undefined;
  let downloader: Downloader | undefined;
  let enginePromise: Promise<{ executor: ReturnType<typeof createGogInstallExecutor>; downloader: Downloader }> | undefined;
  let planningTail: Promise<unknown> = Promise.resolve();
  const runs = new Map<string, Promise<ManagedGameInstall>>();
  const route = managedGogRoute(d.platform, d.arch);
  const view = (job: InstallJob): ManagedGameInstall => {
    const p = progress.get(job.id);
    return { id: job.id, store: 'gog', gameId: job.identity.gameId, name: job.identity.name,
      state: job.state, installDir: job.identity.installDir,
      progress: job.state === 'ready' ? { writtenBytes: p?.totalBytes ?? 1, totalBytes: p?.totalBytes ?? 1, percent: 100 }
        : p ? { ...p, percent: Math.min(100, Math.max(0, Math.round(p.writtenBytes / p.totalBytes * 100))) } : null,
      ...(messages.get(job.id) ? { message: messages.get(job.id) } : {}),
    };
  };
  // Renderer lifetime and event delivery must never decide whether a disk mutation succeeds.
  const emit = (job: InstallJob) => { try { d.onChanged?.(view(job)); } catch { /* observer only */ } };
  async function context() {
    if (!route) throw new Error('Managed GOG installation currently supports Apple Silicon Macs and x64 Linux systems.');
    const session = await d.getSession();
    if (!session) throw new Error('Sign in to your Loadkit account before installing a game.');
    const library = await d.local.getLibrary() as GogLibraryState;
    if (!library.connection || library.connection.status !== 'ready')
      throw new Error('Connect GOG on this device before installing a game.');
    return { session, library };
  }
  async function engine() {
    if (executor && downloader) return { executor, downloader };
    if (!enginePromise) enginePromise = (async () => {
      const backend = await d.ensureBackend();
      const initializedDownloader = d.createDownloader(backend);
      const initializedExecutor = createGogInstallExecutor({
        journal: d.journal, downloader: initializedDownloader,
        authorize: async (job, signal) => {
          const { session } = await context();
          if (session.userId !== job.identity.loadkitUserId) throw new Error('Installation belongs to another Loadkit account.');
          let runtime: ManagedUmuRuntime | undefined;
          if (route!.runtime.kind === 'proton') {
            if (!d.ensureRuntime) throw new Error('The managed Proton runtime is unavailable.');
            messages.set(job.id, 'Preparing the managed Proton runner. The first setup is a large download.'); emit(job);
            runtime = await d.ensureRuntime(signal, value => {
              progress.set(job.id, value); emit(job);
            });
            if (runtime.profile !== job.identity.runtimeProfile) throw new Error('Managed runtime version changed.');
          }
          const lease = await d.local.acquireInstallLease(session.userId, job.identity.storeAccountId, job.identity.gameId, signal,
            save => initializedDownloader.recover(job.id, job.identity.storeAccountId, save));
          messages.delete(job.id);
          return { ...lease, runtime, request: request(job.identity, true), runtimeProfile: route!.runtime.profile };
        },
        verifyAndConfigure: (job, options, lease) => d.verifyInstall(job, initializedDownloader, options, lease.runtime),
        changed: emit,
        progress: (id, value) => {
          progress.set(id, value);
          const job = d.journal.list().find(candidate => candidate.id === id);
          if (job) emit(job);
        },
      });
      downloader = initializedDownloader;
      executor = initializedExecutor;
      return { executor: initializedExecutor, downloader: initializedDownloader };
    })().catch(error => { enginePromise = undefined; throw error; });
    return enginePromise;
  }
  async function run(job: InstallJob) {
    const existing = runs.get(job.id);
    if (existing) return existing;
    const operation = (async () => {
      const current = await engine();
      emit(job);
      try {
        const finished = await current.executor.start(job.id, job.identity.loadkitUserId);
        messages.delete(job.id); emit(finished); return view(finished);
      } catch (error) {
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
  async function plan(gameId: string): Promise<InstallJob> {
    const existing = await findForCurrentUser(gameId);
    if (existing) return existing;
    const { session, library } = await context();
    const owned = library.games.find(game => game.appId === gameId);
    if (!owned) throw new Error('Refresh your GOG library before installing this game.');
    const storage = await d.getStorage();
    const inspected = await d.inspectStorage(storage.selected.path);
    if (inspected.location.status !== 'available' || !inspected.identity)
      throw new Error('Choose an available game folder in Settings before installing.');
    const current = await engine();
    const operationId = randomUUID();
    const stop = new AbortController();
    const lease = await d.local.acquireInstallLease(session.userId, library.connection!.userId, gameId, stop.signal);
    let raw: unknown;
    try {
      raw = await current.downloader.discover({ jobId: operationId,
        request: { gameId, host: { os: route!.hostOs }, contentOs: route!.contentOs, libraryRoot: inspected.identity.path }, credentials: lease.credentials,
        signal: stop.signal, saveCredentials: lease.saveCredentials });
    } finally {
      lease.release();
      await rm(join(d.stateRoot, operationId), { recursive: true, force: true });
    }
    const info = discoverySchema.parse(raw);
    const selectedLanguage = language(info.languages, d.locale);
    const native = route!.runtime.kind === 'native';
    const installRequest = {
      game: { store: 'gog' as const, id: gameId, buildId: info.buildId, os: route!.contentOs, arch: route!.gameArch },
      host: { os: route!.hostOs, arch: d.arch as 'x64' | 'arm64' }, ownership: 'current' as const,
      backend: { revision: GOGDL_REVISION, available: true },
      runtime: native ? { kind: 'native' as const, available: true, provisionable: false }
        : { kind: 'proton' as const, version: route!.runtime.version, configurationHash: route!.runtime.configurationHash,
          available: false, provisionable: true },
      libraryRoot: inspected.identity.path, language: selectedLanguage,
    };
    const installPlan = preflightGogInstall(installRequest, info);
    const provisionableRuntime = installPlan.status === 'setup-required'
      && installPlan.requirements.length === 1 && installPlan.requirements[0] === 'install-runtime';
    if ((installPlan.status !== 'ready' && !provisionableRuntime) || !installPlan.target)
      throw new Error(installPlan.requirements.includes('install-dependencies')
        ? 'This game needs extra components that Loadkit cannot install yet.'
        : `This GOG build is not ready for managed installation on this ${route!.hostOs === 'linux' ? 'Linux system' : 'Mac'}.`);
    return d.journal.create({
      loadkitUserId: session.userId, store: 'gog', storeAccountId: library.connection!.userId,
      gameId, name: owned.name, buildId: installPlan.target.buildId,
      contentPlatform: installPlan.target.contentPlatform, language: installPlan.target.language,
      installDir: installPlan.target.installDir, storage: inspected.identity,
      backendRevision: GOGDL_REVISION, runtimeProfile: route!.runtime.profile,
    });
  }
  const service: ManagedGogInstallService = {
    installed(loadkitUserId?: string): InstalledGame[] {
      if (!loadkitUserId) return [];
      return d.journal.list().filter(job => job.identity.loadkitUserId === loadkitUserId && job.state === 'ready' && job.launch).map(job => ({
        appId: job.identity.gameId, name: job.identity.name, installDir: job.identity.installDir, store: 'gog' as const,
      }));
    },
    readyJob(gameId: string, loadkitUserId?: string) {
      if (!loadkitUserId) return undefined;
      return d.journal.list().find(job => job.identity.loadkitUserId === loadkitUserId
        && job.identity.gameId === gameId && job.state === 'ready' && !!job.launch);
    },
    async get(gameId: string) {
      if (!/^\d+$/.test(gameId)) throw new Error('Invalid GOG game.');
      const job = await findForCurrentUser(gameId);
      return job ? view(job) : null;
    },
    async start(gameId: string) {
      if (!/^\d+$/.test(gameId)) throw new Error('Invalid GOG game.');
      const job = await serializePlanning(() => plan(gameId));
      return job.state === 'ready' ? view(job) : run(job);
    },
    async retry(jobId: string) {
      const { session } = await context();
      const job = d.journal.list().find(candidate => candidate.id === jobId && candidate.identity.loadkitUserId === session.userId);
      if (!job) throw new Error('Installation not found for this account.');
      if (job.state === 'ready') return view(job);
      return run(job);
    },
    async cancel(jobId: string) {
      const { session } = await context();
      const job = d.journal.list().find(candidate => candidate.id === jobId && candidate.identity.loadkitUserId === session.userId);
      if (!job) throw new Error('Installation not found for this account.');
      const current = await engine();
      await current.executor.cancel(job.id);
      const stopped = d.journal.list().find(candidate => candidate.id === job.id);
      if (stopped) emit(stopped);
    },
  };
  return service;
}
