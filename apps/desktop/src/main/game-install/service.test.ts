// @vitest-environment node
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectGameFolder } from '../game-storage';
import { GOGDL_REVISION } from '../gog/preflight';
import { openInstallJournal } from './journal';
import { createManagedGogInstallService, createUnavailableManagedGogInstallService } from './service';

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
  };
  const changed = vi.fn();
  const dependencies = {
    platform: 'darwin', arch: 'arm64', locale: 'en-GB', journal, local,
    getSession: async () => ({ userId: 'owner' }),
    getStorage: async () => ({ selected: storage.location, remembered: false, choices: [storage.location] }),
    inspectStorage: path => inspectGameFolder(path), ensureBackend: async () => ({ executable: process.execPath, sha256: 'a'.repeat(64), revision: GOGDL_REVISION }),
    createDownloader: () => downloader as never, stateRoot: join(dir, 'state'), onChanged: changed,
    verifyInstall: async job => ({ executable: join(job.identity.installDir, 'Contents', 'MacOS', 'game'), args: [],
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
    installDir: join(f.root, 'Fixture.app'), runtimeProfile: 'native-arm64' });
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
  await writeFile(join(f.dir, 'jobs.json'), JSON.stringify({ version: 1, jobs: [raw] }));
  const journal = await openInstallJournal(join(f.dir, 'jobs.json'));
  const downloader = { ...f.downloader, discover: vi.fn(async () => f.info) };
  const service = createManagedGogInstallService({
    ...f.dependencies, journal, createDownloader: () => downloader as never,
  });
  expect((await service.start('123')).state).toBe('ready');
  expect(downloader.discover).not.toHaveBeenCalled();
});

it('fails closed outside the first qualified Apple Silicon route', async () => {
  const f = await fixture();
  const service = createManagedGogInstallService({ ...f.dependencies, platform: 'linux', arch: 'x64' });
  await expect(service.start('123')).rejects.toThrow('Apple Silicon');
  expect(f.journal.list()).toEqual([]);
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
