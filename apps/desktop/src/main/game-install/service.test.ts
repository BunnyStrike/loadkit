// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectGameFolder } from '../game-storage';
import { GOGDL_REVISION } from '../gog/preflight';
import { openInstallJournal, type InstallJob } from './journal';
import { createManagedGogInstallService, createUnavailableManagedGogInstallService } from './service';
import { NATIVE_RUNNER_RELEASE, UMU_RUNNER_RELEASE, RunnerRegistry } from '../runtime/registry';
import { manifestDigest } from '../runtime/manifest';
import { createRunnerService, type RunnerService } from '../runtime/service';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-managed-gog-'))); dirs.push(dir);
  const root = join(dir, 'Games');
  const storage = await inspectGameFolder(root);
  const journal = await openInstallJournal(join(dir, 'jobs.json'));
  const info = { buildId: 'build-1', folder_name: 'Fixture.app', dependencies: [], languages: ['fr-FR', 'en-US'],
    size: { '*': { download_size: 1, disk_size: 1 }, 'en-US': { download_size: 1, disk_size: 1 } } };
  const downloader = {
    discover: vi.fn(async () => info), info: vi.fn(async () => info), download: vi.fn(async (options: any) => {
      options.progress?.({ writtenBytes: 5, totalBytes: 10 });
    }), verify: vi.fn(async () => {}), recover: vi.fn(async () => {}),
  };
  const release = vi.fn();
  const local = {
    getLibrary: vi.fn(async () => ({ available: true, connection: { userId: '42', username: 'player', lastSyncedAt: null, status: 'ready' as const },
      games: [{ appId: '123', name: 'Fixture Game' }], source: 'cache' as const })),
    acquireInstallLease: vi.fn(async () => ({ credentials: { accessToken: 'a', refreshToken: 'r', userId: '42', expiresAt: Date.now() + 60_000 },
      assertCurrent: () => {}, saveCredentials: async () => {}, release })),
    recoverLogins: vi.fn(async (recover: (accountId: string | null, save: () => Promise<void>) => Promise<void>) => { await recover('42', async () => {}); }),
  };
  const changed = vi.fn();
  const realRunner = createRunnerService({ root: join(dir, 'runtimes'), host: { os: 'macos', arch: 'arm64' }, clientVersion: '0.1.43', env: {}, fetch: vi.fn(), spawn: vi.fn() });
  const runner = { ...realRunner, inspectHost: vi.fn(async () => ({ supported: true as const, adapterId: 'native' as const })),
    prepareInstallation: vi.fn<RunnerService['prepareInstallation']>(async (_job, content) => ({ ...content, kind: 'native' })), inspectInstallation: vi.fn(async () => ({ integrity: 'intact' as const, dependencyStatus: 'resolved' as const, instanceId: 'f'.repeat(64), dependencyObservations: [], runnerVersion: '1.0.0' })) };
  const dependencies = {
    runner, platform: 'darwin', arch: 'arm64', locale: 'en-GB', journal, local,
    getSession: async () => ({ userId: 'owner' }),
    getStorage: async () => ({ selected: storage.location, remembered: false, choices: [storage.location] }),
    inspectStorage: (path, expected) => inspectGameFolder(path, expected), ensureBackend: async () => ({ executable: process.execPath, sha256: 'a'.repeat(64), revision: GOGDL_REVISION }),
    createDownloader: () => downloader as never, stateRoot: join(dir, 'state'), onChanged: changed,
    verifyInstall: async job => ({ kind: 'native' as const, executable: join(job.identity.installDir, 'Contents', 'MacOS', 'game'), args: [],
      workingDir: job.identity.installDir, confidence: 'not-launched' as const }),
  } satisfies Parameters<typeof createManagedGogInstallService>[0];
  const service = createManagedGogInstallService(dependencies);
  return { dir, root, journal, info, downloader, local, changed, release, service, dependencies };
}

it('resolves and pins the current Mac build, then installs with bounded progress', async () => {
  const f = await fixture();
  const ready = await f.service.start('123');
  expect(ready).toMatchObject({ store: 'gog', gameId: '123', name: 'Fixture Game', state: 'ready', progress: { percent: 100 } });
  const saved = f.journal.list()[0];
  expect(saved.identity).toMatchObject({ buildId: 'build-1', contentPlatform: 'osx', language: 'en-US',
    installDir: join(f.root, 'Fixture.app'), runtimeProfile: NATIVE_RUNNER_RELEASE.releaseId });
  expect(f.downloader.discover).toHaveBeenCalledOnce();
  expect(f.downloader.info).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    game: expect.objectContaining({ buildId: 'build-1' }),
  }) }));
  expect(f.changed.mock.calls.flat().some((job: any) => job.state === 'downloading' && job.progress?.percent === 50)).toBe(true);
  expect(f.service.installed('owner')).toEqual([{ appId: '123', name: 'Fixture Game', installDir: join(f.root, 'Fixture.app'), store: 'gog' }]);
  expect(f.service.installed('another-user')).toEqual([]);
  expect(f.service.readyJob('123', 'another-user')).toBeUndefined();
  expect(f.release).toHaveBeenCalled();
});

it('requires a device-local GOG authorization and current ownership before creating files', async () => {
  const f = await fixture();
  f.local.getLibrary.mockResolvedValue({ available: true, connection: null, games: [], source: 'unavailable' } as never);
  await expect(f.service.start('123')).rejects.toThrow('Connect GOG');
  expect(f.journal.list()).toEqual([]);
  expect(f.downloader.discover).not.toHaveBeenCalled();
});

it('resumes the existing exact job instead of rediscovering or taking over another folder', async () => {
  const f = await fixture();
  await f.service.start('123');
  const saved = f.journal.list()[0];
  // Simulate a restart after verification was invalidated by a later disk check.
  const raw = JSON.parse(JSON.stringify(saved)); raw.state = 'interrupted'; delete raw.launch;
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(f.dir, 'jobs.json'), JSON.stringify({ version: 2, jobs: [raw] }));
  const journal = await openInstallJournal(join(f.dir, 'jobs.json'));
  const downloader = { ...f.downloader, discover: vi.fn(async () => f.info) };
  const service = createManagedGogInstallService({
    ...f.dependencies, journal, createDownloader: () => downloader as never,
  });
  expect((await service.start('123')).state).toBe('ready');
  expect(downloader.discover).not.toHaveBeenCalled();
});

it('fails closed outside the explicitly qualified host routes', async () => {
  const f = await fixture();
  const service = createManagedGogInstallService({ ...f.dependencies, platform: 'linux', arch: 'arm64' });
  await expect(service.start('123')).rejects.toThrow('x64 Linux');
  expect(f.journal.list()).toEqual([]);
});

it('passes verified Windows content to the selected adapter without global profile assumptions', async () => {
  const f = await fixture();
  const runtime = { kind: 'umu' as const, executable: join(f.root, 'Fixture.app', 'Game.exe'), args: [], workingDir: join(f.root, 'Fixture.app'),
    confidence: 'not-launched' as const, runnerPath: '/runtime/umu', runnerSha256: 'a'.repeat(64), protonPath: '/runtime/proton', protonSha256: 'b'.repeat(64),
    prefixPath: '/prefix', dataRoot: '/data', cacheRoot: '/cache', configurationHash: 'c'.repeat(64) };
  f.dependencies.runner.prepareInstallation.mockResolvedValue(runtime);
  const service = createManagedGogInstallService({ ...f.dependencies, platform: 'linux', arch: 'x64',
    verifyInstall: async () => ({ kind: 'umu', executable: runtime.executable, args: [], workingDir: runtime.workingDir, confidence: 'not-launched' }) });
  expect((await service.start('123')).state).toBe('ready');
  expect(f.journal.list()[0].selection?.releaseId).toBe(UMU_RUNNER_RELEASE.releaseId);
  expect(f.dependencies.runner.prepareInstallation).toHaveBeenCalledOnce();
  expect(f.downloader.discover).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ contentOs: 'windows' }) }));
});

it('persists selection A before provisioning and retries A after B becomes default, while new installs choose B', async () => {
  const f = await fixture();
  f.dependencies.runner.prepareInstallation.mockImplementationOnce(async job => {
    expect(f.journal.list()[0].selection).toEqual(job.selection);
    throw new Error('interrupted');
  });
  await expect(f.service.start('123')).rejects.toThrow();
  const original = f.journal.list()[0];
  expect(original.selection?.releaseId).toBe(NATIVE_RUNNER_RELEASE.releaseId);
  const b = { ...NATIVE_RUNNER_RELEASE, releaseId: 'loadkit:native-b', version: '2.0.0' };
  const registry = new RunnerRegistry([NATIVE_RUNNER_RELEASE, b], [{ host: b.host, content: b.content, releaseId: b.releaseId, manifestDigest: manifestDigest(b) }]);
  const selectionRunner = createRunnerService({ root: join(f.dir, 'runtime'), registry, host: b.host, clientVersion: '0.1.43', env: {}, fetch: vi.fn(), spawn: vi.fn() });
  const service = createManagedGogInstallService({ ...f.dependencies, registry, runner: { ...f.dependencies.runner, selectionFor: selectionRunner.selectionFor, paths: selectionRunner.paths } });
  expect((await service.retry(original.id)).state).toBe('ready');
  expect(f.journal.list()[0].selection?.releaseId).toBe(original.selection?.releaseId);
  expect(f.journal.list()[0].identity).toEqual(original.identity);
  f.local.getLibrary.mockResolvedValue({ ...(await f.local.getLibrary()), games: [{ appId: '456', name: 'New game' }] });
  f.downloader.discover.mockResolvedValue({ ...f.info, folder_name: 'New.app' });
  f.downloader.info.mockResolvedValue({ ...f.info, folder_name: 'New.app' });
  expect((await service.start('456')).state).toBe('ready');
  expect(f.journal.list()[1].selection?.releaseId).toBe(b.releaseId);
});

it('projects recovery history without allowing Play, retry or installation writes', async () => {
  const f = await fixture();
  await f.service.start('123');
  const saved = f.journal.list()[0];
  await f.journal.markRecovery(saved.id, saved.attempt, { code: 'unknown-legacy-profile', message: 'Restore the original runner.' });
  expect(await f.service.get('123')).toMatchObject({ state: 'recovery-needed', message: 'Restore the original runner.' });
  expect(f.service.readyJob('123', 'owner')).toBeUndefined();
  expect(f.service.installed('owner')).toEqual([]);
  await expect(f.service.retry(saved.id)).rejects.toThrow('Restore');
});

it('rejects unavailable drives and account changes before backend or runner writes', async () => {
  const f = await fixture();
  const backend = vi.fn(f.dependencies.ensureBackend);
  const service = createManagedGogInstallService({ ...f.dependencies, ensureBackend: backend,
    inspectStorage: async () => ({ location: { ...(await f.dependencies.getStorage()).selected, status: 'missing' as const } }) });
  await expect(service.start('123')).rejects.toThrow();
  expect(backend).not.toHaveBeenCalled();
  expect(f.dependencies.runner.prepareInstallation).not.toHaveBeenCalled();
  f.local.acquireInstallLease.mockRejectedValue(new Error('account changed'));
  await expect(createManagedGogInstallService({ ...f.dependencies, ensureBackend: backend }).start('123')).rejects.toThrow();
  expect(backend).not.toHaveBeenCalled();
});

it('coalesces two rapid starts for the same game into one plan and one installation', async () => {
  const f = await fixture();
  const [first, second] = await Promise.all([f.service.start('123'), f.service.start('123')]);
  expect(first.id).toBe(second.id);
  expect(first.state).toBe('ready');
  expect(f.downloader.discover).toHaveBeenCalledOnce();
  expect(f.downloader.download).toHaveBeenCalledOnce();
  expect(f.journal.list()).toHaveLength(1);
});

it('keeps the app usable when install history cannot be opened', async () => {
  const service = createUnavailableManagedGogInstallService();
  expect(service.installed('owner')).toEqual([]);
  expect(service.readyJob('123', 'owner')).toBeUndefined();
  await expect(service.get('123')).resolves.toBeNull();
  await expect(service.start('123')).rejects.toThrow('existing game files were left alone');
});

it('rejects host prerequisites before downloader or discovery writes', async () => {
  const f = await fixture(); const backend = vi.fn(f.dependencies.ensureBackend);
  f.dependencies.runner.inspectHost.mockRejectedValue(new Error('Missing host prerequisite'));
  await expect(createManagedGogInstallService({ ...f.dependencies, ensureBackend: backend }).start('123')).rejects.toThrow();
  expect(backend).not.toHaveBeenCalled(); expect(f.journal.list()).toEqual([]);
});

it('blocks invalid saved configuration in both history and installed projections', async () => {
  const f = await fixture(); await f.service.start('123');
  const saved = f.journal.list()[0]; saved.selection!.configurationDigest = '0'.repeat(64);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(f.dir, 'jobs.json'), JSON.stringify({ version: 2, jobs: [saved] }));
  const journal = await openInstallJournal(join(f.dir, 'jobs.json'));
  const service = createManagedGogInstallService({ ...f.dependencies, journal });
  expect(await service.get('123')).toMatchObject({ state: 'recovery-needed' });
  expect(service.installed('owner')).toEqual([]); expect(service.readyJob('123', 'owner')).toBeUndefined();
});

it('keeps an unresolved instance provisional and refuses fresh dependency drift', async () => {
  const f = await fixture();
  f.dependencies.runner.inspectInstallation.mockResolvedValue({ integrity: 'intact', dependencyStatus: 'unresolved', instanceId: 'f'.repeat(64), dependencyObservations: [], runnerVersion: undefined } as never);
  expect((await f.service.start('123')).state).toBe('ready');
  expect(f.journal.list()[0].selectionFinalized).toBe(false);
  const g = await fixture();
  g.dependencies.runner.inspectInstallation.mockResolvedValue({ integrity: 'intact', dependencyStatus: 'drifted', instanceId: 'f'.repeat(64), dependencyObservations: [], runnerVersion: undefined } as never);
  await expect(g.service.start('123')).rejects.toThrow();
  expect(g.journal.list()[0].selectionFinalized).toBe(false); expect(g.journal.list()[0].state).toBe('failed');
});

it('retains the mutation lease through canceled runner worker cleanup', async () => {
  const f = await fixture(); let ready!: () => void, cleanup!: () => void;
  const preparing = new Promise<void>(resolve => { ready = resolve; });
  const cleaned = new Promise<void>(resolve => { cleanup = resolve; });
  f.dependencies.runner.prepareInstallation.mockImplementation(async (_job, content, signal) => {
    ready();
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    await cleaned; return { ...content, kind: 'native' };
  });
  const running = f.service.start('123'); const outcome = running.catch(error => error);
  await preparing;
  const saved = f.journal.list()[0]; const canceled = f.service.cancel(saved.id);
  await expect(f.dependencies.runner.processes.withMutation(saved.id, async () => {})).rejects.toThrow('in use');
  cleanup(); await canceled; expect(await outcome).toMatchObject({ code: 'cancelled' });
  await expect(f.dependencies.runner.processes.withMutation(saved.id, async () => 'released')).resolves.toBe('released');
});

it('migrates an unknown legacy profile into visible blocked history and projects damaged rows without actionable paths', async () => {
  const f = await fixture(); await f.service.start('123'); const saved = f.journal.list()[0];
  delete saved.selection; delete saved.selectionFinalized; saved.identity.runtimeProfile = 'unknown-legacy';
  const { writeFile } = await import('node:fs/promises');
  const { migrateLegacyInstallJobs } = await import('../runtime/migration');
  await writeFile(join(f.dir, 'jobs.json'), JSON.stringify({ version: 1, jobs: [saved] }));
  const journal = await openInstallJournal(join(f.dir, 'jobs.json')); await migrateLegacyInstallJobs(journal);
  const service = createManagedGogInstallService({ ...f.dependencies, journal });
  expect(await service.get('123')).toMatchObject({ state: 'recovery-needed', message: expect.stringContaining('unrecognized legacy') });
  expect(service.readyJob('123', 'owner')).toBeUndefined(); await expect(service.retry(saved.id)).rejects.toThrow('unrecognized legacy');
  await writeFile(join(f.dir, 'damaged.json'), JSON.stringify({ version: 2, jobs: [{ ...saved, state: 'bogus' }] }));
  const damagedJournal = await openInstallJournal(join(f.dir, 'damaged.json'));
  const damaged = createManagedGogInstallService({ ...f.dependencies, journal: damagedJournal });
  expect(await damaged.get('123')).toMatchObject({ id: '', installDir: '', state: 'recovery-needed' });
  expect(damaged.installed('owner')).toEqual([]);
});

it('retries saved selection when the registry has no current default for its route', async () => {
  const f = await fixture(); f.dependencies.runner.prepareInstallation.mockRejectedValueOnce(new Error('interrupted'));
  await expect(f.service.start('123')).rejects.toThrow();
  const saved = f.journal.list()[0];
  const registry = new RunnerRegistry([NATIVE_RUNNER_RELEASE], []);
  const service = createManagedGogInstallService({ ...f.dependencies, registry });
  expect((await service.retry(saved.id)).state).toBe('ready');
  expect(f.journal.list()[0].identity).toEqual(saved.identity);
});

it('installs verified native content through the real adapter and keeps spawn separate from compatibility evidence', async () => {
  const f = await fixture();
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { EventEmitter } = await import('node:events');
  const { verifyNativeMacGogInstall } = await import('../gog/verify-install');
  const child = Object.assign(new EventEmitter(), { pid: 123456, kill: () => true });
  const spawn = vi.fn(() => { queueMicrotask(() => child.emit('spawn')); return child; }), fetch = vi.fn();
  const runner = createRunnerService({ root: join(f.dir, 'native-runtime'), host: NATIVE_RUNNER_RELEASE.host,
    clientVersion: '0.1.43', env: {}, fetch, spawn });
  f.downloader.download.mockImplementation(async options => {
    const job = f.journal.list().find(row => row.id === options.jobId)!;
    const binaryDir = join(job.identity.installDir, 'Contents', 'MacOS'), metadataDir = join(job.identity.installDir, 'Contents', 'Resources');
    const manifests = join(f.dependencies.stateRoot, job.id, 'heroic_gogdl', 'manifests');
    await Promise.all([binaryDir, metadataDir, manifests].map(dir => mkdir(dir, { recursive: true })));
    const binary = Buffer.alloc(32); binary.writeUInt32LE(0xfeedfacf); binary.writeUInt32LE(0x0100000c, 4);
    await writeFile(join(binaryDir, 'game'), binary, { mode: 0o700 });
    await writeFile(join(metadataDir, 'goggame-123.info'), JSON.stringify({ gameId: '123', playTasks: [{ isPrimary: true, path: 'Contents/MacOS/game' }] }));
    await writeFile(join(manifests, '123'), JSON.stringify({ baseProductId: '123', buildId: 'build-1', installDirectory: 'Fixture.app', HGLInstallLanguage: 'en-US', HGLdlcs: [] }));
  });
  const service = createManagedGogInstallService({ ...f.dependencies, runner,
    verifyInstall: (job, downloader, options) => verifyNativeMacGogInstall(job, f.dependencies.stateRoot, downloader, options) });
  expect((await service.start('123')).state).toBe('ready');
  const job = service.readyJob('123', 'owner')!;
  expect(job.selectionFinalized).toBe(true); expect(fetch).not.toHaveBeenCalled(); expect(spawn).not.toHaveBeenCalled();
  const running = await runner.launch(job);
  expect(spawn).toHaveBeenCalledWith(job.launch!.executable, [], expect.objectContaining({ shell: false }));
  expect(f.journal.list()[0].launch?.confidence).toBe('not-launched');
  child.emit('exit', 0); await running.exited;
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function stoppedJob(f: Fixture, service = f.service) {
  f.downloader.download.mockRejectedValueOnce(new Error('network dropped'));
  await expect(service.start('123')).rejects.toThrow();
  const job = f.journal.list()[0];
  expect(job.state).toBe('failed');
  return job;
}
function reconnectGog(f: Fixture, userId: string) {
  f.local.getLibrary.mockResolvedValue({ available: true, connection: { userId, username: 'player', lastSyncedAt: null, status: 'ready' as const },
    games: [{ appId: '123', name: 'Fixture Game' }], source: 'cache' as const });
  f.local.acquireInstallLease.mockResolvedValue({ credentials: { accessToken: 'a', refreshToken: 'r', userId, expiresAt: Date.now() + 60_000 },
    assertCurrent: () => {}, saveCredentials: async () => {}, release: f.release });
}
const markerOf = async (installDir: string) => JSON.parse(await readFile(join(installDir, '.loadkit-install.json'), 'utf8'));
// The library folder now exists, so its storage anchor may tighten; the folder and drive must not move.
const sameFolder = (identity: InstallJob['identity']) => ({ ...identity, storage: expect.objectContaining({ path: identity.storage.path, device: identity.storage.device }) });
const samePin = (job: InstallJob) => expect.objectContaining({ installationId: job.id, releaseId: job.selection!.releaseId, manifestDigest: job.selection!.manifestDigest });

it('re-plans a stopped job in place after GOG publishes a new build, keeping its id, folder and runner', async () => {
  const f = await fixture(); const failed = await stoppedJob(f);
  const build2 = { ...f.info, buildId: 'build-2' };
  f.downloader.discover.mockResolvedValue(build2); f.downloader.info.mockResolvedValue(build2);
  // The first retry discovers the build change before touching game files.
  await expect(f.service.retry(failed.id)).rejects.toThrow('install plan');
  expect(f.downloader.download).toHaveBeenCalledOnce();
  expect(f.journal.list()).toEqual([expect.objectContaining({ id: failed.id, state: 'failed', identity: failed.identity })]);
  expect((await f.service.start('123')).state).toBe('ready');
  const [replanned] = f.journal.list();
  expect(f.journal.list()).toHaveLength(1);
  expect(replanned).toMatchObject({ id: failed.id, identity: sameFolder({ ...failed.identity, buildId: 'build-2' }), selection: samePin(failed) });
  expect(replanned.attempt).toBeGreaterThan(failed.attempt);
  expect(await markerOf(failed.identity.installDir)).toEqual({ id: failed.id, identity: replanned.identity });
  expect(f.downloader.discover).toHaveBeenCalledTimes(2);
});

it('re-plans a stopped job for a reconnected GOG account when the user retries it', async () => {
  const f = await fixture(); const failed = await stoppedJob(f);
  reconnectGog(f, '43');
  expect((await f.service.retry(failed.id)).state).toBe('ready');
  expect(f.journal.list()).toEqual([expect.objectContaining({ id: failed.id, state: 'ready', identity: sameFolder({ ...failed.identity, storeAccountId: '43' }), selection: samePin(failed) })]);
  expect(await markerOf(failed.identity.installDir)).toEqual({ id: failed.id, identity: f.journal.list()[0].identity });
});

it('re-plans a stopped job pinned to an older download backend revision', async () => {
  const f = await fixture(); const failed = await stoppedJob(f);
  await writeFile(join(f.dir, 'jobs.json'), JSON.stringify({ version: 2, jobs: [{ ...failed, identity: { ...failed.identity, backendRevision: 'older-revision' } }] }));
  const journal = await openInstallJournal(join(f.dir, 'jobs.json'));
  const service = createManagedGogInstallService({ ...f.dependencies, journal });
  expect((await service.start('123')).state).toBe('ready');
  expect(journal.list()).toEqual([expect.objectContaining({ id: failed.id, identity: sameFolder(failed.identity) })]);
});

it('never re-plans a running or ready job', async () => {
  const f = await fixture();
  let started!: () => void, finish!: () => void;
  const downloading = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { finish = resolve; });
  f.downloader.download.mockImplementationOnce(async () => { started(); await gate; });
  const first = f.service.start('123');
  await downloading;
  const running = f.journal.list()[0];
  reconnectGog(f, '43');
  const second = f.service.start('123');
  finish();
  expect((await first).state).toBe('ready');
  expect((await second).id).toBe(running.id);
  expect((await f.service.start('123')).state).toBe('ready');
  expect(f.journal.list()).toEqual([expect.objectContaining({ id: running.id, identity: running.identity })]);
  expect(f.downloader.discover).toHaveBeenCalledOnce();
});

it('never re-plans or adopts another Loadkit user\'s stopped job', async () => {
  const f = await fixture();
  const theirs = await stoppedJob(f, createManagedGogInstallService({ ...f.dependencies, getSession: async () => ({ userId: 'other-user' }) }));
  const marker = await markerOf(theirs.identity.installDir);
  reconnectGog(f, '43');
  await expect(f.service.retry(theirs.id)).rejects.toThrow('not found');
  await expect(f.service.start('123')).rejects.toThrow('already belongs');
  expect(f.journal.list()).toEqual([theirs]);
  expect(await markerOf(theirs.identity.installDir)).toEqual(marker);
});

it('plans a new job when the fresh plan resolves to another folder, leaving the old job and files alone', async () => {
  const f = await fixture(); const failed = await stoppedJob(f);
  const marker = await markerOf(failed.identity.installDir);
  const renamed = { ...f.info, folder_name: 'Renamed.app' };
  f.downloader.discover.mockResolvedValue(renamed); f.downloader.info.mockResolvedValue(renamed);
  reconnectGog(f, '43');
  const started = await f.service.start('123');
  expect(started).toMatchObject({ state: 'ready', installDir: join(f.root, 'Renamed.app') });
  expect(started.id).not.toBe(failed.id);
  expect(f.journal.list().find(job => job.id === failed.id)).toEqual(failed);
  expect(await markerOf(failed.identity.installDir)).toEqual(marker);
});

it('refuses to re-plan into a folder whose marker belongs to another installation', async () => {
  const f = await fixture(); const failed = await stoppedJob(f);
  const foreign = { id: crypto.randomUUID(), identity: failed.identity };
  await writeFile(join(failed.identity.installDir, '.loadkit-install.json'), JSON.stringify(foreign));
  reconnectGog(f, '43');
  await expect(f.service.start('123')).rejects.toThrow('another installation');
  expect(f.journal.list()).toEqual([failed]);
  expect(await markerOf(failed.identity.installDir)).toEqual(foreign);
});

it('names the owner with every update, and cleans up lookup folders no job owns', async () => {
  const f = await fixture();
  await f.service.start('123');
  expect(new Set(f.changed.mock.calls.map(call => call[1]))).toEqual(new Set(['owner']));
  const state = join(f.dir, 'state'), jobId = f.journal.list()[0].id, orphan = randomUUID();
  for (const id of [jobId, orphan]) await mkdir(join(state, id, 'auth-x'), { recursive: true });
  await f.service.recoverLogins();
  expect(await readdir(state)).toEqual([jobId]);
});
it('looks for leftover logins before a new build lookup', async () => {
  const f = await fixture(), orphan = randomUUID();
  await mkdir(join(f.dir, 'state', orphan, 'auth-x'), { recursive: true });
  f.local.acquireInstallLease.mockImplementationOnce((async (...args: unknown[]) => {
    await (args[4] as (save: () => Promise<void>) => Promise<void>)(async () => {});
    expect(await readdir(join(f.dir, 'state'))).toEqual([]);
    throw new Error('stop here');
  }) as never);
  await expect(f.service.start('123')).rejects.toThrow('stop here');
});
