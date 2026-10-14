// @vitest-environment node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectGameFolder } from '../game-storage';
import { LEGENDARY_REVISION } from '../epic/legendary-artifact';
import { LegendaryError } from '../epic/legendary';
import { createRunnerService, type RunnerService } from '../runtime/service';
import { createManagedEpicInstallService } from './epic-service';
import { openInstallJournal } from './journal';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const APP = 'dc9d2e595d0e4650b35d659f90d41059';
const ACCOUNT = 'a'.repeat(32);
function pe() { const b = Buffer.alloc(256); b.write('MZ', 0, 'binary'); b.writeUInt32LE(0x80, 0x3c); b.write('PE\0\0', 0x80, 'binary'); b.writeUInt16LE(0x8664, 0x84); return b; }

async function fixture(options: { platform?: NodeJS.Platform } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-managed-epic-'))); dirs.push(dir);
  const root = join(dir, 'Games'); await mkdir(root, { recursive: true });
  const home = join(dir, 'home'); await mkdir(home, { recursive: true });
  const storage = await inspectGameFolder(root);
  const journal = await openInstallJournal(join(dir, 'epic-jobs.json'), { store: 'epic' });
  let record: { install_path: string; executable: string; version: string; platform: string } | null = null;
  let buildVersion = '1.2.10';
  let cloudStatus: 'same' | 'remote-newer' | 'local-newer' | 'none' | 'unknown' = 'same';
  const info = () => ({ game: { app_name: APP, title: 'Alan Wake 2', cloud_saves_supported: true, cloud_save_folder: null },
    manifest: { disk_size: 1, download_size: 1, launch_exe: 'AlanWake2.exe', build_version: buildVersion } });
  const backend = {
    info: vi.fn(async () => info()),
    install: vi.fn(async (_app: string, libraryRoot: string, folder: string, o: any) => {
      const installDir = join(libraryRoot, folder);
      await mkdir(installDir, { recursive: true }); await writeFile(join(installDir, 'AlanWake2.exe'), pe());
      record = { install_path: installDir, executable: 'AlanWake2.exe', version: buildVersion, platform: 'Windows' };
      o.progress?.({ writtenBytes: 5, totalBytes: 10 });
    }),
    update: vi.fn(async () => { record = { ...record!, version: buildVersion }; }),
    importGame: vi.fn(async (_app: string, installDir: string) => {
      record = { install_path: installDir, executable: 'AlanWake2.exe', version: buildVersion, platform: 'Windows' };
    }),
    verify: vi.fn(async () => {}),
    repair: vi.fn(async () => {}),
    launchParams: vi.fn(),
    syncSaves: vi.fn(async (_app: string, _path: string, mode: string) => (mode === 'report' ? cloudStatus : 'same')),
    installedRecord: vi.fn(async () => record),
    sweep: vi.fn(async () => {}),
  };
  const release = vi.fn();
  const local = {
    getLibrary: vi.fn(async () => ({ available: true, connection: { userId: ACCOUNT, username: 'player', lastSyncedAt: null, status: 'ready' as const },
      games: [{ appId: APP, name: 'Alan Wake 2' }], source: 'cache' as const })),
    acquireInstallLease: vi.fn(async () => ({ credentials: { accessToken: 'a', refreshToken: 'r', userId: ACCOUNT, expiresAt: Date.now() + 60_000 },
      assertCurrent: () => {}, saveCredentials: async () => {}, release })),
  };
  const realRunner = createRunnerService({ root: join(dir, 'runtimes'), host: { os: 'linux', arch: 'x64' }, clientVersion: '0.1.52', env: {}, fetch: vi.fn(), spawn: vi.fn() });
  const runner = { ...realRunner,
    inspectHost: vi.fn(async () => ({ supported: true as const, adapterId: 'umu' as const })),
    prepareInstallation: vi.fn<RunnerService['prepareInstallation']>(async (job, content) => {
      const prefixPath = realRunner.paths(job).prefixPath;
      await mkdir(join(prefixPath, 'drive_c', 'users', 'steamuser'), { recursive: true });
      return { ...content, kind: 'umu', runnerPath: '/runtime/umu', runnerSha256: 'a'.repeat(64), protonPath: '/runtime/proton', protonSha256: 'b'.repeat(64),
        prefixPath, dataRoot: '/data', cacheRoot: '/cache', configurationHash: 'c'.repeat(64) };
    }),
    inspectInstallation: vi.fn(async () => ({ integrity: 'intact' as const, dependencyStatus: 'resolved' as const, instanceId: 'f'.repeat(64), dependencyObservations: [], runnerVersion: '1.0.0' })) };
  const processes = { listProcesses: vi.fn(() => [] as { pid: number; cmdline: string }[]) };
  const heroic = { readFile: (p: string) => readFileSync(p, 'utf8'), exists: (p: string) => existsSync(p),
    isDirectory: (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } }, homeDir: () => home, env: () => undefined };
  const changed = vi.fn();
  const inspectStorage = vi.fn((path: string, expected?: Parameters<typeof inspectGameFolder>[1]) => inspectGameFolder(path, expected));
  const dependencies = {
    runner: runner as unknown as RunnerService, platform: options.platform ?? 'linux' as NodeJS.Platform, arch: 'x64', locale: 'en-GB', journal, local,
    getSession: async () => ({ userId: 'owner' }),
    getStorage: async () => ({ selected: storage.location, remembered: false, choices: [storage.location] }),
    inspectStorage, backend: async () => backend as never, heroic, processes, stateRoot: join(dir, 'state'), onChanged: changed,
  };
  const service = createManagedEpicInstallService(dependencies);
  async function installHeroic() {
    const installDir = join(home, 'Games', 'Heroic', 'AlanWake2');
    await mkdir(installDir, { recursive: true }); await writeFile(join(installDir, 'AlanWake2.exe'), pe());
    const config = join(home, '.var', 'app', 'com.heroicgameslauncher.hgl', 'config', 'heroic', 'legendaryConfig', 'legendary');
    await mkdir(config, { recursive: true });
    const installedText = JSON.stringify({ [APP]: { app_name: APP, title: 'Alan Wake 2', install_path: installDir, executable: 'AlanWake2.exe', version: '1.2.10', platform: 'Windows' } });
    await writeFile(join(config, 'installed.json'), installedText);
    const prefix = join(home, 'Games', 'Heroic', 'Prefixes', 'Alan Wake 2');
    const saveDir = join(prefix, 'drive_c', 'users', 'deck', 'AppData', 'Local', 'Remedy', 'AlanWake2');
    await mkdir(saveDir, { recursive: true }); await writeFile(join(saveDir, 'slot1.sav'), 'deck-save');
    return { installDir, installedFile: join(config, 'installed.json'), installedText, prefix };
  }
  return { dir, root, journal, backend, local, runner, processes, changed, inspectStorage, service, dependencies, release,
    setBuild: (value: string) => { buildVersion = value; }, setCloud: (value: typeof cloudStatus) => { cloudStatus = value; },
    setRecord: (value: typeof record) => { record = value; }, installHeroic };
}

it('start downloads with the folder named after the title', async () => {
  const f = await fixture();
  const ready = await f.service.start(APP);
  expect(ready).toMatchObject({ store: 'epic', gameId: APP, name: 'Alan Wake 2', state: 'ready', origin: 'download', progress: { percent: 100 } });
  expect(f.backend.install).toHaveBeenCalledWith(APP, f.root, 'Alan Wake 2', expect.anything());
  expect(f.journal.list()[0].identity).toMatchObject({ store: 'epic', origin: 'download', buildId: '1.2.10', contentPlatform: 'windows',
    language: 'en', backendRevision: LEGENDARY_REVISION, installDir: join(f.root, 'Alan Wake 2') });
  expect(f.service.installed('owner')).toEqual([{ appId: APP, name: 'Alan Wake 2', installDir: join(f.root, 'Alan Wake 2'), store: 'epic' }]);
  expect(f.service.readyJob(APP, 'owner')?.state).toBe('ready');
  expect(f.service.readyJob(APP, 'someone-else')).toBeUndefined();
  expect(f.release).toHaveBeenCalled();
  // The Legendary lease carries the connected account's display name, never the other way round.
  expect(f.backend.install.mock.calls[0][3].lease.displayName).toBe('player');
});

it('adopt imports the Heroic folder in place and migrates saves', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  const ready = await f.service.adopt(APP);
  expect(ready).toMatchObject({ state: 'ready', origin: 'adopted', installDir: heroic.installDir });
  expect(f.backend.install).not.toHaveBeenCalled();
  expect(f.backend.importGame).toHaveBeenCalledWith(APP, heroic.installDir, expect.anything());
  const job = f.journal.list()[0];
  const copied = join(job.launch!.kind === 'umu' ? job.launch!.prefixPath : '', 'drive_c', 'users', 'steamuser', 'AppData', 'Local', 'Remedy', 'AlanWake2', 'slot1.sav');
  expect(await readFile(copied, 'utf8')).toBe('deck-save');
  expect(await readFile(heroic.installedFile, 'utf8')).toBe(heroic.installedText);
  expect(JSON.parse(await readFile(join(heroic.installDir, '.loadkit-install.json'), 'utf8')).id).toBe(job.id);
  expect(ready.message).toMatch(/Copied 1 save file/);
});

it('adopt refuses when the drive is unavailable before importing', async () => {
  const f = await fixture();
  await f.installHeroic();
  // The drive disappears after the lease is taken, right before the import step.
  f.local.acquireInstallLease.mockImplementationOnce(async () => {
    f.inspectStorage.mockResolvedValue({ location: { status: 'unavailable' } as never });
    return { credentials: { accessToken: 'a', refreshToken: 'r', userId: ACCOUNT, expiresAt: Date.now() + 60_000 }, assertCurrent: () => {}, saveCredentials: async () => {}, release: f.release };
  });
  await expect(f.service.adopt(APP)).rejects.toThrow(/game drive is unavailable/);
  expect(f.backend.importGame).not.toHaveBeenCalled();
  expect(f.journal.list()[0].state).toBe('failed');
});

it('refuses adoption while Heroic is running the game', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  f.processes.listProcesses.mockReturnValue([{ pid: 9, cmdline: `wine ${heroic.installDir}/AlanWake2.exe` }]);
  await expect(f.service.adopt(APP)).rejects.toThrow(/Close the game in Heroic/);
  expect(f.journal.list()).toEqual([]);
  expect(f.backend.importGame).not.toHaveBeenCalled();
});

it('refuses adoption when Heroic has no such install', async () => {
  const f = await fixture();
  await expect(f.service.adopt(APP)).rejects.toThrow('This game is not installed in Heroic.');
  expect(f.journal.list()).toEqual([]);
});

it('holds launch when the cloud save is newer', async () => {
  const f = await fixture();
  f.setCloud('remote-newer');
  const ready = await f.service.start(APP);
  const id = ready.id;
  expect(ready).toMatchObject({ state: 'ready', cloud: 'remote-newer' });
  expect(f.service.readyJob(APP, 'owner')).toBeUndefined();
  expect(f.service.installed('owner')).toEqual([]);
  expect(await f.service.get(APP)).toMatchObject({ cloud: 'remote-newer' });
  expect(JSON.parse(await readFile(join(f.dir, 'state', 'cloud-holds.json'), 'utf8'))).toEqual({ [id]: 'remote-newer' });
  expect((await stat(join(f.dir, 'state', 'cloud-holds.json'))).mode & 0o777).toBe(0o600);
  // A restarted service still sees the hold.
  const again = createManagedEpicInstallService(f.dependencies);
  expect(again.readyJob(APP, 'owner')).toBeUndefined();
  const resolved = await f.service.resolveCloud(id, 'use-cloud');
  expect(resolved.cloud).toBeUndefined();
  expect(f.backend.syncSaves).toHaveBeenCalledWith(APP, expect.stringContaining('AlanWake2'), 'download', expect.anything());
  expect(f.service.readyJob(APP, 'owner')?.id).toBe(id);
  expect(JSON.parse(await readFile(join(f.dir, 'state', 'cloud-holds.json'), 'utf8'))).toEqual({});
});

it('keep-local force-uploads and uploads a newer local save at install', async () => {
  const f = await fixture();
  f.setCloud('local-newer');
  await f.service.start(APP);
  expect(f.backend.syncSaves).toHaveBeenCalledWith(APP, expect.any(String), 'upload', expect.anything());
  const g = await fixture();
  g.setCloud('remote-newer');
  const held = await g.service.start(APP);
  await g.service.resolveCloud(held.id, 'keep-local');
  expect(g.backend.syncSaves).toHaveBeenLastCalledWith(APP, expect.any(String), 'force-upload', expect.anything());
  expect(g.service.readyJob(APP, 'owner')).toBeDefined();
});

it('treats a corrupt holds file as empty', async () => {
  const f = await fixture();
  await mkdir(join(f.dir, 'state'), { recursive: true });
  await writeFile(join(f.dir, 'state', 'cloud-holds.json'), '{not json');
  const ready = await f.service.start(APP);
  expect(ready.cloud).toBeUndefined();
  expect(f.service.readyJob(APP, 'owner')).toBeDefined();
});

it('flags content-changed when installed version differs', async () => {
  const f = await fixture();
  await f.service.start(APP);
  f.setRecord({ ...(await f.backend.installedRecord())!, version: '1.2.11' });
  expect(await f.service.get(APP)).toMatchObject({ state: 'recovery-needed' });
  expect(f.service.readyJob(APP, 'owner')).toBeUndefined();
  expect(f.journal.list()[0].recovery?.code).toBe('content-changed');
});

it('checkContent refreshes the cache for synchronous readers', async () => {
  const f = await fixture();
  await f.service.start(APP);
  f.setRecord({ ...(await f.backend.installedRecord())!, version: '1.2.11' });
  expect(f.service.readyJob(APP, 'owner')).toBeDefined();
  await expect(f.service.checkContent(f.journal.list()[0].id)).resolves.toBe('changed');
  expect(f.service.readyJob(APP, 'owner')).toBeUndefined();
});

it('refuses on a Mac', async () => {
  const f = await fixture({ platform: 'darwin' });
  await expect(f.service.start(APP)).rejects.toThrow(/x64 Linux/);
  await expect(f.service.adopt(APP)).rejects.toThrow(/x64 Linux/);
  expect(f.journal.list()).toEqual([]);
});

it('update replans the build and downloads with --update-only', async () => {
  const f = await fixture();
  const ready = await f.service.start(APP);
  f.setBuild('1.2.11');
  const updated = await f.service.update(ready.id);
  expect(updated.state).toBe('ready');
  expect(f.backend.update).toHaveBeenCalledOnce();
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.11');
  const marker = JSON.parse(await readFile(join(f.root, 'Alan Wake 2', '.loadkit-install.json'), 'utf8'));
  expect(marker.identity.buildId).toBe('1.2.11');
  expect(f.service.readyJob(APP, 'owner')?.identity.buildId).toBe('1.2.11');
});

it('reports an available update at most once per hour', async () => {
  const f = await fixture();
  let clock = 1_000_000;
  const service = createManagedEpicInstallService({ ...f.dependencies, now: () => clock });
  await service.start(APP);
  f.backend.info.mockClear();
  f.setBuild('1.2.11');
  expect(await service.get(APP)).toMatchObject({ state: 'ready', updateAvailable: '1.2.11' });
  expect(await service.get(APP)).toMatchObject({ updateAvailable: '1.2.11' });
  expect(f.backend.info).toHaveBeenCalledTimes(1);
  clock += 61 * 60_000;
  await service.get(APP);
  expect(f.backend.info).toHaveBeenCalledTimes(2);
});

it('repair re-verifies after a content change and accepts the installed build', async () => {
  const f = await fixture();
  const ready = await f.service.start(APP);
  f.setRecord({ ...(await f.backend.installedRecord())!, version: '1.2.11' });
  await f.service.checkContent(ready.id);
  const repaired = await f.service.repair(ready.id);
  expect(repaired.state).toBe('ready');
  expect(f.backend.repair).toHaveBeenCalledOnce();
  expect(f.journal.list()[0]).toMatchObject({ identity: { buildId: '1.2.11' } });
  expect(f.journal.list()[0].recovery).toBeUndefined();
  expect(f.service.readyJob(APP, 'owner')).toBeDefined();
});

it('shows only fixed Epic wording when the backend fails', async () => {
  const f = await fixture();
  f.backend.install.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.start(APP)).rejects.toThrow('The Epic operation did not finish. Your files are kept.');
  f.backend.install.mockRejectedValueOnce(new Error('legendary: /home/secret/path exploded'));
  const job = f.journal.list()[0];
  let message = '';
  await f.service.retry(job.id).catch((e: Error) => { message = e.message; });
  expect(message).not.toMatch(/legendary|secret/i);
  expect(message).toMatch(/could not finish/);
});

it('requires a build for Windows', async () => {
  const f = await fixture();
  f.backend.info.mockResolvedValueOnce({ game: { app_name: APP, title: 'Alan Wake 2' } } as never);
  await expect(f.service.start(APP)).rejects.toThrow('Epic has no Windows build of this game for Loadkit.');
  expect(f.journal.list()).toEqual([]);
  expect(dirname(f.root)).toBe(f.dir);
});
