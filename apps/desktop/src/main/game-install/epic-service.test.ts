// @vitest-environment node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectGameFolder } from '../game-storage';
import { LEGENDARY_REVISION } from '../epic/legendary-artifact';
import { LegendaryError } from '../epic/legendary';
import { GogError } from '../gog/provider';
import { migrateSaves } from '../epic/save-migration';
import { createRunnerService, type RunnerService } from '../runtime/service';
import { createManagedEpicInstallService } from './epic-service';
import { openInstallJournal } from './journal';
import { commitRunnerSwitch } from './runner-switch';
import { GE_PROTON_RUNNER_RELEASE } from '../runtime/registry';

vi.mock('../epic/save-migration', async original => {
  const real = await original<typeof import('../epic/save-migration')>();
  return { ...real, migrateSaves: vi.fn(real.migrateSaves) };
});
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
    // Like real Legendary: import is a no-op ("already installed") while a record exists, and records the latest build otherwise.
    importGame: vi.fn(async (_app: string, installDir: string) => {
      if (record) return;
      record = { install_path: installDir, executable: 'AlanWake2.exe', version: buildVersion, platform: 'Windows' };
    }),
    verify: vi.fn(async () => {}),
    // Plain repair restores the RECORDED build; --repair-and-update moves the record to the latest build.
    repair: vi.fn(async () => {}),
    repairAndUpdate: vi.fn(async () => { record = { ...record!, version: buildVersion }; }),
    uninstallKeepFiles: vi.fn(async () => { record = null; }),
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
  await savesInTarget(f, join(f.root, 'Alan Wake 2'));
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

it('keep-local force-uploads, and a newer local save is never uploaded at install time', async () => {
  const f = await fixture();
  f.setCloud('local-newer');
  const ready = await f.service.start(APP);
  expect(f.backend.syncSaves.mock.calls.map(call => call[2])).toEqual(['report']);
  expect(ready.message).toMatch(/upload after you play/);
  const g = await fixture();
  g.setCloud('remote-newer');
  await savesInTarget(g, join(g.root, 'Alan Wake 2'));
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

it('a job switched to another Proton build still passes the plan check and updates in place', async () => {
  const f = await fixture();
  const ready = await f.service.start(APP);
  const job = f.journal.list()[0];
  const selection = { ...f.runner.selectionFor(job.id, GE_PROTON_RUNNER_RELEASE), generation: 2, prefixId: job.selection!.prefixId };
  await commitRunnerSwitch(job, { selection, launch: job.launch!, preparedOrder: 1109, restorePrefix: async () => {} }, { journal: f.journal });
  const switched = f.journal.list()[0];
  expect(switched.identity.runtimeProfile).toBe(GE_PROTON_RUNNER_RELEASE.releaseId);
  f.setBuild('1.2.11');
  const updated = await f.service.update(ready.id);
  expect(updated.state).toBe('ready');
  expect(f.journal.list()[0]).toMatchObject({ identity: { buildId: '1.2.11', runtimeProfile: GE_PROTON_RUNNER_RELEASE.releaseId }, selection: { releaseId: GE_PROTON_RUNNER_RELEASE.releaseId, generation: 2 } });
  const marker = JSON.parse(await readFile(join(f.root, 'Alan Wake 2', '.loadkit-install.json'), 'utf8'));
  expect(marker.identity.runtimeProfile).toBe(GE_PROTON_RUNNER_RELEASE.releaseId);
  expect(f.service.readyJob(APP, 'owner')?.id).toBe(ready.id);
});

/** Resolves on the next change notification matching `match`; no timers involved. */
function nextChange(f: Awaited<ReturnType<typeof fixture>>, match: (job: any) => boolean) {
  return new Promise<any>(resolve => { f.changed.mockImplementation((job: any) => { if (match(job)) resolve(job); }); });
}
it('reports an available update at most once per hour', async () => {
  const f = await fixture();
  let clock = 1_000_000;
  const service = createManagedEpicInstallService({ ...f.dependencies, now: () => clock });
  await service.start(APP);
  f.backend.info.mockClear();
  f.setBuild('1.2.11');
  const first = nextChange(f, job => job.state === 'ready' && job.updateAvailable === '1.2.11');
  // The check runs in the background, so the first read has no answer yet.
  expect((await service.get(APP))?.updateAvailable).toBeUndefined();
  await first;
  expect(await service.get(APP)).toMatchObject({ state: 'ready', updateAvailable: '1.2.11' });
  expect(f.backend.info).toHaveBeenCalledTimes(1);
  clock += 61 * 60_000;
  const second = nextChange(f, job => job.state === 'ready');
  await service.get(APP);
  await second;
  await service.quiesce();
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

const acquireHeld = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.local.acquireInstallLease.mockImplementation(async () => { throw new GogError('busy'); });

it('maps a busy Epic lease to a plain message without a generic failure', async () => {
  const f = await fixture();
  acquireHeld(f);
  await expect(f.service.start(APP)).rejects.toThrow('Epic is busy with another operation. Try again in a moment.');
  expect(f.journal.list()).toEqual([]);
  // Existing job: the executor reports the same safe message.
  f.local.acquireInstallLease.mockImplementation(async () => ({ credentials: { accessToken: 'a', refreshToken: 'r', userId: ACCOUNT, expiresAt: Date.now() + 60_000 },
    assertCurrent: () => {}, saveCredentials: async () => {}, release: f.release }));
  f.backend.install.mockRejectedValueOnce(new LegendaryError('failed'));
  await f.service.start(APP).catch(() => {});
  acquireHeld(f);
  await expect(f.service.retry(f.journal.list()[0].id)).rejects.toThrow(/busy with another operation/);
});

/** A lease request that stays pending until the caller aborts it, like the real one. */
function hangingLease(f: Awaited<ReturnType<typeof fixture>>) {
  let requested!: () => void;
  const state = { aborted: 0, whenRequested: new Promise<void>(resolve => { requested = resolve; }) };
  f.local.acquireInstallLease.mockImplementation(((_o: string, _a: string, _g: string, signal: AbortSignal) => new Promise((_, reject) => {
    requested();
    signal.addEventListener('abort', () => { state.aborted++; reject(new GogError('cancelled')); }, { once: true });
  })) as never);
  return state;
}
it('get() resolves while the background update check is still waiting for its lease, and quiesce waits it out', async () => {
  const f = await fixture();
  await f.service.start(APP);
  const lease = hangingLease(f);
  // If get() awaited the pending lease this would never resolve.
  expect(await f.service.get(APP)).toMatchObject({ state: 'ready' });
  await lease.whenRequested;
  await f.service.quiesce();
  expect(lease.aborted).toBe(1);
});

it('a mutation cancels and awaits the background check before it proceeds', async () => {
  const f = await fixture();
  const ready = await f.service.start(APP);
  const lease = hangingLease(f);
  await f.service.get(APP);
  await lease.whenRequested;
  await f.service.retry(ready.id);
  expect(lease.aborted).toBe(1);
});

it('does not start a background check while another job is queued', async () => {
  const f = await fixture();
  await f.service.start(APP);
  await f.journal.create({ ...f.journal.list()[0].identity, gameId: 'b'.repeat(32), installDir: join(f.root, 'Other') });
  f.local.acquireInstallLease.mockClear();
  await f.service.get(APP);
  await f.service.quiesce();
  expect(f.local.acquireInstallLease).not.toHaveBeenCalled();
});

it('notices a Heroic update made after adoption', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  const ready = await f.service.adopt(APP);
  expect(JSON.parse(await readFile(join(f.dir, 'state', 'adoptions.json'), 'utf8'))[ready.id]).toMatchObject({ heroicVersion: '1.2.10', savesMigrated: true });
  expect(await f.service.checkContent(ready.id)).toBe('ok');
  await writeFile(heroic.installedFile, heroic.installedText.replace('1.2.10', '1.2.12'));
  expect(await f.service.checkContent(ready.id)).toBe('changed');
  expect(f.service.readyJob(APP, 'owner')).toBeUndefined();
  expect(f.journal.list()[0].recovery?.code).toBe('content-changed');
});

it('adopting an outdated Heroic install repairs it in place to the latest build', async () => {
  const f = await fixture();
  await f.installHeroic();
  f.setBuild('1.2.11');
  const ready = await f.service.adopt(APP);
  expect(ready.state).toBe('ready');
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.11');
  const order = [f.backend.importGame, f.backend.repair, f.backend.verify].map(fn => fn.mock.invocationCallOrder[0]);
  expect(order[0]).toBeLessThan(order[1]); expect(order[1]).toBeLessThan(order[2]);
});

it('fails an adoption when import exits cleanly without recording the folder', async () => {
  const f = await fixture();
  await f.installHeroic();
  f.backend.importGame.mockImplementationOnce(async () => {});
  await expect(f.service.adopt(APP)).rejects.toThrow('Epic could not recognise the game files in this folder.');
  expect(f.journal.list()[0].state).toBe('failed');
});

it('lists the checked folders when no Heroic saves are found', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  await rm(join(heroic.prefix, 'drive_c', 'users', 'deck', 'AppData'), { recursive: true });
  const ready = await f.service.adopt(APP);
  expect(ready.message).toMatch(/No Heroic saves were found to copy\. Checked: .*AlanWake2/);
});

async function savesInTarget(f: Awaited<ReturnType<typeof fixture>>, installDir: string) {
  const dir = join(`${installDir}.loadkit-prefix`, 'drive_c', 'users', 'steamuser', 'AppData', 'Local', 'Remedy', 'AlanWake2');
  await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'slot1.sav'), 'existing');
  return dir;
}
it('stops the adoption on a save collision and never touches the cloud', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  const dir = await savesInTarget(f, heroic.installDir);
  await expect(f.service.adopt(APP)).rejects.toThrow(/would be overwritten at .*slot1\.sav/);
  expect(f.journal.list()[0].state).toBe('failed');
  expect(f.backend.syncSaves).not.toHaveBeenCalled();
  expect(await readFile(join(dir, 'slot1.sav'), 'utf8')).toBe('existing');
});

it('stops the adoption when save migration throws and never touches the cloud', async () => {
  const f = await fixture();
  await f.installHeroic();
  vi.mocked(migrateSaves).mockRejectedValueOnce(new Error('EACCES /secret'));
  await expect(f.service.adopt(APP)).rejects.toThrow(/Heroic saves could not be copied/);
  expect(f.journal.list()[0].state).toBe('failed');
  expect(f.backend.syncSaves).not.toHaveBeenCalled();
});

it('does not migrate saves again on retry after a successful migration', async () => {
  const f = await fixture();
  await f.installHeroic();
  vi.mocked(migrateSaves).mockClear();
  f.backend.syncSaves.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.adopt(APP)).rejects.toThrow();
  expect(migrateSaves).toHaveBeenCalledTimes(1);
  // A restarted service reads the persisted fact instead of colliding with its own copy.
  const again = createManagedEpicInstallService(f.dependencies);
  const ready = await again.retry(f.journal.list()[0].id);
  expect(ready.state).toBe('ready');
  expect(migrateSaves).toHaveBeenCalledTimes(1);
  expect(ready.message).toMatch(/Copied 1 save file/);
});

it('refuses to retry or update an adopted job while Heroic runs the game', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  f.backend.importGame.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.adopt(APP)).rejects.toThrow();
  f.processes.listProcesses.mockReturnValue([{ pid: 9, cmdline: `wine ${heroic.installDir}/AlanWake2.exe` }]);
  const id = f.journal.list()[0].id;
  await expect(f.service.retry(id)).rejects.toThrow(/Close the game in Heroic/);
  expect(f.backend.importGame).toHaveBeenCalledTimes(1);
  f.processes.listProcesses.mockReturnValue([]);
  await f.service.retry(id);
  f.processes.listProcesses.mockReturnValue([{ pid: 9, cmdline: `wine ${heroic.installDir}/AlanWake2.exe` }]);
  f.setBuild('1.2.11');
  await expect(f.service.update(id)).rejects.toThrow(/Close the game in Heroic/);
  await expect(f.service.repair(id)).rejects.toThrow(/Close the game in Heroic/);
  expect(f.journal.list()[0].state).toBe('ready');
});

it('refuses update while another installation is running and leaves the job ready', async () => {
  const f = await fixture();
  const ready = await f.service.start(APP);
  const other = await f.journal.create({ ...f.journal.list()[0].identity, gameId: 'b'.repeat(32), installDir: join(f.root, 'Other') });
  await f.journal.transition(other.id, other.attempt, 'preflight');
  f.setBuild('1.2.11');
  await expect(f.service.update(ready.id)).rejects.toThrow('Another game installation is already running.');
  expect(f.journal.list().find(job => job.id === ready.id)).toMatchObject({ state: 'ready', identity: { buildId: '1.2.10' } });
});

it('reports a job held in any recovery state as changed', async () => {
  const f = await fixture();
  const ready = await f.service.start(APP);
  const job = f.journal.list()[0];
  await f.journal.markRecovery(job.id, job.attempt, { code: 'invalid-selection', message: 'Restore it.' });
  expect(await f.service.checkContent(ready.id)).toBe('changed');
});

it('adoptable lists owned Heroic games that are idle and not yet taken', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  expect(await f.service.adoptable('owner')).toEqual([{ appName: APP, title: 'Alan Wake 2' }]);
  f.processes.listProcesses.mockReturnValue([{ pid: 9, cmdline: `wine ${heroic.installDir}/AlanWake2.exe` }]);
  expect(await f.service.adoptable('owner')).toEqual([]);
  f.processes.listProcesses.mockReturnValue([]);
  f.local.getLibrary.mockResolvedValueOnce({ available: true, connection: { userId: ACCOUNT, username: 'p', lastSyncedAt: null, status: 'ready' as const }, games: [], source: 'cache' as const });
  expect(await f.service.adoptable('owner')).toEqual([]);
});

async function adoptedReady(f: Awaited<ReturnType<typeof fixture>>) {
  const heroic = await f.installHeroic();
  const ready = await f.service.adopt(APP);
  return { heroic, ready };
}
it('retrying a failed update of an adopted job finishes the update instead of re-adopting', async () => {
  const f = await fixture();
  const { ready } = await adoptedReady(f);
  f.setBuild('1.2.11');
  f.backend.update.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.update(ready.id)).rejects.toThrow();
  expect(f.journal.list()[0]).toMatchObject({ state: 'failed', identity: { buildId: '1.2.11' } });
  const done = await f.service.retry(ready.id);
  expect(done.state).toBe('ready');
  expect(f.backend.update).toHaveBeenCalledTimes(2);
  expect(f.backend.importGame).toHaveBeenCalledTimes(1);
  expect(f.backend.repair).not.toHaveBeenCalled();
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.11');
});

it('repair of a failed adopted update restores the installed build and ends ready', async () => {
  const f = await fixture();
  const { ready } = await adoptedReady(f);
  f.setBuild('1.2.11');
  f.backend.update.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.update(ready.id)).rejects.toThrow();
  const done = await f.service.repair(ready.id);
  expect(done.state).toBe('ready');
  expect(f.backend.repair).toHaveBeenCalledOnce();
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.10');
});

it('treats Heroic drift as unknown-but-not-ok when the adoption record is missing', async () => {
  const f = await fixture();
  const { heroic, ready } = await adoptedReady(f);
  await writeFile(join(f.dir, 'state', 'adoptions.json'), '{}');
  const restarted = createManagedEpicInstallService(f.dependencies);
  expect(await restarted.checkContent(ready.id)).toBe('ok');
  await writeFile(heroic.installedFile, heroic.installedText.replace('1.2.10', '1.2.12'));
  expect(await restarted.checkContent(ready.id)).toBe('changed');
});

it('replaces cloud wording on each verification instead of appending', async () => {
  const f = await fixture();
  f.setCloud('local-newer');
  const first = await f.service.start(APP);
  await f.service.repair(first.id);
  const message = f.journal.list()[0] && (await f.service.get(APP))?.message;
  expect(message?.match(/upload after you play/g)).toHaveLength(1);
});

it('refuses to retry an adopted update while Heroic runs the game', async () => {
  const f = await fixture();
  const { heroic, ready } = await adoptedReady(f);
  f.setBuild('1.2.11');
  f.backend.update.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.update(ready.id)).rejects.toThrow();
  f.processes.listProcesses.mockReturnValue([{ pid: 9, cmdline: `wine ${heroic.installDir}/AlanWake2.exe` }]);
  await expect(f.service.retry(ready.id)).rejects.toThrow(/Close the game in Heroic/);
  expect(f.backend.update).toHaveBeenCalledTimes(1);
  f.processes.listProcesses.mockReturnValue([]);
  expect((await f.service.retry(ready.id)).state).toBe('ready');
  expect(f.backend.update).toHaveBeenCalledTimes(2);
});

it('an interrupted outdated adoption that meets a newer build re-adopts and repairs instead of updating', async () => {
  const f = await fixture();
  await f.installHeroic();
  f.setBuild('1.2.11');
  f.backend.repair.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.adopt(APP)).rejects.toThrow();
  expect(f.journal.list()[0]).toMatchObject({ state: 'failed', identity: { buildId: '1.2.11' } });
  f.setBuild('1.2.12');
  const done = await f.service.retry(f.journal.list()[0].id);
  expect(done.state).toBe('ready');
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.12');
  expect(f.backend.importGame).toHaveBeenCalledTimes(2);
  // The second import was a no-op on the 1.2.11 record: plain repair would restore 1.2.11 and loop on verify.
  expect(f.backend.repair).toHaveBeenCalledTimes(1);
  expect(f.backend.repairAndUpdate).toHaveBeenCalledTimes(1);
  expect(await f.backend.installedRecord()).toMatchObject({ version: '1.2.12' });
  expect(f.backend.update).not.toHaveBeenCalled();
});

it('retrying a replanned adoption whose first import already recorded an older build reaches ready', async () => {
  const f = await fixture();
  await f.installHeroic();
  // First attempt imports (records 1.2.10) and then fails before verification finishes.
  f.backend.verify.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.adopt(APP)).rejects.toThrow();
  expect(await f.backend.installedRecord()).toMatchObject({ version: '1.2.10' });
  f.setBuild('1.2.11');
  const done = await f.service.retry(f.journal.list()[0].id);
  expect(done.state).toBe('ready');
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.11');
  expect(f.backend.repairAndUpdate).toHaveBeenCalledOnce();
  expect(f.backend.repair).not.toHaveBeenCalled();
});

it('a verify failure offers Repair, which repairs the files and ends ready', async () => {
  const f = await fixture();
  await f.installHeroic();
  f.backend.verify.mockRejectedValueOnce(new LegendaryError('verify'));
  await expect(f.service.adopt(APP)).rejects.toThrow(/Use Repair/);
  const id = f.journal.list()[0].id;
  expect(f.journal.list()[0].state).toBe('failed');
  const done = await f.service.repair(id);
  expect(done.state).toBe('ready');
  expect(f.backend.repair).toHaveBeenCalledOnce();
  expect(f.service.readyJob(APP, 'owner')?.id).toBe(id);
});

it('Retry after a verify failure repairs instead of re-running the same failing path', async () => {
  const f = await fixture();
  await f.installHeroic();
  f.backend.verify.mockRejectedValueOnce(new LegendaryError('verify'));
  await expect(f.service.adopt(APP)).rejects.toThrow(/Use Repair/);
  const id = f.journal.list()[0].id;
  // A restarted service still knows the last failure was a verify mismatch.
  const again = createManagedEpicInstallService(f.dependencies);
  const done = await again.retry(id);
  expect(done.state).toBe('ready');
  expect(f.backend.repair).toHaveBeenCalledOnce();
  expect(f.backend.importGame).toHaveBeenCalledTimes(1);
  // Success clears the remembered failure: a later ordinary failure retries normally.
  expect(JSON.parse(await readFile(join(f.dir, 'state', 'failures.json'), 'utf8'))).toEqual({});
});

it('Retry after a content-changed failure also repairs', async () => {
  const f = await fixture();
  await f.service.start(APP);
  const id = f.journal.list()[0].id;
  f.setBuild('1.2.11');
  // The update reaches a different build than planned: verification refuses it.
  f.backend.update.mockImplementationOnce(async () => { f.setRecord({ ...(await f.backend.installedRecord())!, version: '1.2.12' }); });
  await expect(f.service.update(id)).rejects.toThrow(/changed outside Loadkit/);
  const done = await f.service.retry(id);
  expect(done.state).toBe('ready');
  expect(f.backend.repair).toHaveBeenCalledOnce();
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.12');
});

it('Repair after Heroic updated the game to Epic\'s current build re-registers it there without downloading', async () => {
  const f = await fixture();
  const { heroic, ready } = await adoptedReady(f);
  f.setBuild('1.2.12');
  await writeFile(heroic.installedFile, heroic.installedText.replace('1.2.10', '1.2.12'));
  expect(await f.service.checkContent(ready.id)).toBe('changed');
  const done = await f.service.repair(ready.id);
  expect(done.state).toBe('ready');
  expect(f.backend.uninstallKeepFiles).toHaveBeenCalledOnce();
  expect(f.backend.importGame).toHaveBeenCalledTimes(2);
  expect(f.backend.uninstallKeepFiles.mock.invocationCallOrder[0]).toBeLessThan(f.backend.importGame.mock.invocationCallOrder[1]);
  expect(f.backend.repair).not.toHaveBeenCalled();
  expect(f.backend.repairAndUpdate).not.toHaveBeenCalled();
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.12');
  // Heroic's files are never written, and the new Heroic version is the baseline from now on.
  expect(await readFile(heroic.installedFile, 'utf8')).toBe(heroic.installedText.replace('1.2.10', '1.2.12'));
  expect(await f.service.checkContent(ready.id)).toBe('ok');
});

it('Repair after Heroic moved the game to a build older than Epic\'s current one repairs to the latest, never back', async () => {
  const f = await fixture();
  const { heroic, ready } = await adoptedReady(f);
  await writeFile(heroic.installedFile, heroic.installedText.replace('1.2.10', '1.2.11'));
  f.setBuild('1.2.12');
  expect(await f.service.checkContent(ready.id)).toBe('changed');
  const done = await f.service.repair(ready.id);
  expect(done.state).toBe('ready');
  expect(f.backend.repairAndUpdate).toHaveBeenCalledOnce();
  expect(f.backend.repair).not.toHaveBeenCalled();
  expect(f.backend.uninstallKeepFiles).not.toHaveBeenCalled();
  expect(f.journal.list()[0].identity.buildId).toBe('1.2.12');
  expect(await f.backend.installedRecord()).toMatchObject({ version: '1.2.12' });
  expect(await f.service.checkContent(ready.id)).toBe('ok');
});

it('Repair of a failed download that Epic never recorded installs it again instead of repairing nothing', async () => {
  const f = await fixture();
  f.backend.install.mockRejectedValueOnce(new LegendaryError('failed'));
  await expect(f.service.start(APP)).rejects.toThrow();
  const done = await f.service.repair(f.journal.list()[0].id);
  expect(done.state).toBe('ready');
  expect(f.backend.repair).not.toHaveBeenCalled();
  expect(f.backend.install).toHaveBeenCalledTimes(2);
});

it('a newer cloud save with nothing local is just downloaded at install, with no choice to make', async () => {
  const f = await fixture();
  f.setCloud('remote-newer');
  const ready = await f.service.start(APP);
  expect(ready.cloud).toBeUndefined();
  expect(f.backend.syncSaves.mock.calls.map(call => call[2])).toEqual(['report', 'download']);
  expect(f.service.readyJob(APP, 'owner')).toBeDefined();
  expect(JSON.parse(await readFile(join(f.dir, 'state', 'cloud-sync.json'), 'utf8'))[ready.id]).toEqual({ baseline: '0:0:0' });
});

it('records this device\'s save baseline when install finds the cloud up to date, and after a cloud choice', async () => {
  const f = await fixture();
  const dir = await savesInTarget(f, join(f.root, 'Alan Wake 2'));
  const ready = await f.service.start(APP);
  const job = f.journal.list()[0];
  expect(f.service.cloudSaves.baseline(job)).toMatch(/^1:8:\d+$/);
  await writeFile(join(dir, 'slot2.sav'), 'more');
  f.setCloud('remote-newer');
  await f.service.cloudSaves.hold(job);
  expect((await f.service.get(APP))?.cloud).toBe('remote-newer');
  await f.service.resolveCloud(ready.id, 'keep-local');
  expect(f.service.cloudSaves.baseline(job)).toMatch(/^2:12:\d+$/);
});

it('remembers an owed upload, says so, and retries it from the game page when idle', async () => {
  const f = await fixture();
  await savesInTarget(f, join(f.root, 'Alan Wake 2'));
  const ready = await f.service.start(APP);
  const job = f.journal.list()[0];
  // The game is running: the retry must wait.
  const launched = vi.spyOn(f.runner.processes, 'isLaunched').mockReturnValue(true);
  await f.service.cloudSaves.markUploadPending(job);
  expect(JSON.parse(await readFile(join(f.dir, 'state', 'cloud-sync.json'), 'utf8'))[ready.id]).toMatchObject({ uploadPending: true });
  expect((await f.service.get(APP))?.message).toMatch(/not reached Epic cloud yet/);
  await f.service.quiesce();
  expect(f.backend.syncSaves).not.toHaveBeenCalledWith(APP, expect.any(String), 'upload', expect.anything());
  launched.mockReturnValue(false);
  const restarted = createManagedEpicInstallService(f.dependencies);
  await restarted.get(APP);
  await restarted.quiesce();
  expect(f.backend.syncSaves).toHaveBeenCalledWith(APP, expect.stringContaining('AlanWake2'), 'upload', expect.anything());
  expect(restarted.cloudSaves.uploadPending(job)).toBe(false);
  expect((await restarted.get(APP))?.message ?? '').not.toMatch(/not reached Epic cloud yet/);
});

it('refuses Update and Repair while Heroic\'s own Legendary works on the game, naming only the app', async () => {
  const f = await fixture();
  const { ready } = await adoptedReady(f);
  f.setBuild('1.2.11');
  f.processes.listProcesses.mockReturnValue([{ pid: 7, cmdline: `/opt/Heroic/resources/app.asar.unpacked/build/bin/x64/linux/legendary update ${APP} -y` }]);
  await expect(f.service.update(ready.id)).rejects.toThrow(/Close the game in Heroic/);
  await expect(f.service.repair(ready.id)).rejects.toThrow(/Close the game in Heroic/);
  expect(f.journal.list()[0].state).toBe('ready');
});

it('tells the player to quit Loadkit\'s own running game instead of blaming Heroic', async () => {
  const f = await fixture();
  const { ready, heroic } = await adoptedReady(f);
  f.setBuild('1.2.11');
  vi.spyOn(f.runner.processes, 'isLaunched').mockReturnValue(true);
  f.processes.listProcesses.mockReturnValue([{ pid: 8, cmdline: `umu-run ${heroic.installDir}/AlanWake2.exe` }]);
  await expect(f.service.update(ready.id)).rejects.toThrow('Quit the game before updating or repairing it.');
  await expect(f.service.repair(ready.id)).rejects.toThrow('Quit the game before updating or repairing it.');
});

it('ignores Loadkit\'s own Legendary and Wine prefix when checking for Heroic', async () => {
  const f = await fixture();
  const { ready, heroic } = await adoptedReady(f);
  const own = createManagedEpicInstallService({ ...f.dependencies, ownProcessPaths: ['/loadkit/backends'] });
  f.processes.listProcesses.mockReturnValue([
    { pid: 9, cmdline: `/usr/bin/python3 -I /loadkit/backends/legendary/legendary info ${APP} --json` },
    { pid: 10, cmdline: `wineserver ${heroic.installDir}.loadkit-prefix` },
  ]);
  expect((await own.repair(ready.id)).state).toBe('ready');
});

it('without a Loadkit session the game page and library still show the managed game for the stored-account owner', async () => {
  const f = await fixture();
  await f.service.start(APP);
  const offline = createManagedEpicInstallService({ ...f.dependencies, getSession: async () => { throw new Error('offline'); },
    resolveOwner: async () => 'owner' });
  expect(await offline.get(APP)).toMatchObject({ state: 'ready', gameId: APP });
  expect(offline.installed('owner')).toHaveLength(1);
  const stranger = createManagedEpicInstallService({ ...f.dependencies, getSession: async () => null, resolveOwner: async () => 'someone-else' });
  expect(await stranger.get(APP)).toBeNull();
});

it('quiesce waits for a background check that already started Legendary instead of killing it mid-refresh', async () => {
  const f = await fixture();
  await f.service.start(APP);
  let finishInfo!: () => void; let started!: () => void;
  const whenStarted = new Promise<void>(resolve => { started = resolve; });
  let infoSignal: AbortSignal | undefined;
  f.backend.info.mockImplementationOnce((async (_app: string, o: { signal: AbortSignal }) => {
    infoSignal = o.signal; started();
    await new Promise<void>(resolve => { finishInfo = resolve; });
    return { game: { app_name: APP, title: 'Alan Wake 2' }, manifest: { disk_size: 1, download_size: 1, launch_exe: 'a.exe', build_version: '1.2.11' } };
  }) as never);
  await f.service.get(APP);
  await whenStarted;
  let quiet = false;
  const quiescing = f.service.quiesce().then(() => { quiet = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(quiet).toBe(false);
  expect(infoSignal?.aborted).toBe(false);
  finishInfo();
  await quiescing;
  expect(quiet).toBe(true);
  expect((await f.service.get(APP))?.updateAvailable).toBe('1.2.11');
});

it('copies Heroic saves from both Epic\'s save folder and the researched fallback folder', async () => {
  const f = await fixture();
  const heroic = await f.installHeroic();
  const epicDir = join(heroic.prefix, 'drive_c', 'users', 'deck', 'Documents', 'AW2');
  await mkdir(epicDir, { recursive: true }); await writeFile(join(epicDir, 'cloud.sav'), 'epic-folder');
  f.backend.info.mockImplementation((async () => ({ game: { app_name: APP, title: 'Alan Wake 2', cloud_saves_supported: true, cloud_save_folder: '{UserDir}/AW2' },
    manifest: { disk_size: 1, download_size: 1, launch_exe: 'AlanWake2.exe', build_version: '1.2.10' } })) as never);
  vi.mocked(migrateSaves).mockClear();
  const ready = await f.service.adopt(APP);
  expect(vi.mocked(migrateSaves).mock.calls[0][0].templates).toEqual(['{UserDir}/AW2', '{AppData}/Remedy/AlanWake2']);
  expect(ready.message).toMatch(/Copied 2 save files/);
  const prefix = f.journal.list()[0].launch!.kind === 'umu' ? (f.journal.list()[0].launch as { prefixPath: string }).prefixPath : '';
  expect(await readFile(join(prefix, 'drive_c', 'users', 'steamuser', 'Documents', 'AW2', 'cloud.sav'), 'utf8')).toBe('epic-folder');
  expect(await readFile(join(prefix, 'drive_c', 'users', 'steamuser', 'AppData', 'Local', 'Remedy', 'AlanWake2', 'slot1.sav'), 'utf8')).toBe('deck-save');
});

it('an unavailable Epic component is unknown, never "changed outside Loadkit"', async () => {
  const f = await fixture();
  await f.service.start(APP);
  const id = f.journal.list()[0].id;
  const offline = createManagedEpicInstallService({ ...f.dependencies, backend: async () => { throw new LegendaryError('backend'); } });
  expect(await offline.checkContent(id)).toBe('unknown');
  expect(offline.cachedContent(id)).toBeUndefined();
  const page = await offline.get(APP);
  expect(page).toMatchObject({ state: 'ready' });
  expect(page?.message ?? '').not.toMatch(/changed outside Loadkit/);
  expect(offline.readyJob(APP, 'owner')).toBeDefined();
  expect(f.journal.list()[0].recovery).toBeUndefined();
  expect(f.service.cachedContent(id)).toBe('ok');
});
