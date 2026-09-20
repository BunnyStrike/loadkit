// @vitest-environment node
import { mkdtemp, realpath, readFile, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { createGogInstallExecutor, gogRequiredBytes } from './executor';
import { openInstallJournal, type InstallJob } from './journal';
import { inspectGameFolder } from '../game-storage';
import { GOGDL_REVISION } from '../gog/preflight';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'gog-executor-'))); dirs.push(dir);
  const root = join(dir, 'My Games');
  const storage = (await inspectGameFolder(root)).identity!;
  const journal = await openInstallJournal(join(dir, 'journal.json'));
  const job = await journal.create({ loadkitUserId: 'owner', store: 'gog', storeAccountId: '42', gameId: '123', buildId: 'build-1',
    name: 'Fixture Game',
    contentPlatform: 'osx', language: 'en-US', installDir: join(root, 'Fixture.app'), storage, backendRevision: GOGDL_REVISION, runtimeProfile: 'native-arm64' });
  const request = { game: { store: 'gog', id: '123', buildId: 'build-1', os: 'macos', arch: 'arm64' }, host: { os: 'macos', arch: 'arm64' }, ownership: 'current',
    backend: { revision: GOGDL_REVISION, available: true }, runtime: { kind: 'native', available: true, provisionable: false }, libraryRoot: root, language: 'en-US' };
  const info = { buildId: 'build-1', folder_name: 'Fixture.app', dependencies: [], size: { '*': { download_size: 1, disk_size: 1 } } };
  const authorize = vi.fn(async () => ({ request, runtimeProfile: 'native-arm64', credentials: { accessToken: 'fixture', refreshToken: 'fixture', userId: '42', expiresAt: Date.now()+3600000 }, assertCurrent: () => {}, release: () => {}, saveCredentials: async () => {} }));
  const downloader = { verify: vi.fn(async () => {}), recover: vi.fn(async () => {}), discover: vi.fn(async () => info), info: vi.fn(async () => info), download: vi.fn(async () => {}) };
  const verifyAndConfigure = vi.fn(async () => ({ kind: 'native' as const, executable: join(root, 'Fixture.app', 'Contents', 'MacOS', 'game'), args: [],
    workingDir: join(root, 'Fixture.app'), confidence: 'not-launched' as const }));
  const d = { journal, authorize, downloader, verifyAndConfigure };
  return { dir, root, job, info, d, executor: createGogInstallExecutor(d) };
}
it('binds storage and sequences download then independent verification before ready', async () => {
  const f = await fixture();
  f.d.verifyAndConfigure.mockImplementation(async () => {
    expect(f.d.journal.list()[0].state).toBe('verifying');
    return { kind: 'native' as const, executable: join(f.job.identity.installDir, 'Contents', 'MacOS', 'game'), args: [],
      workingDir: f.job.identity.installDir, confidence: 'not-launched' as const };
  });
  expect((await f.executor.start(f.job.id, 'owner')).state).toBe('ready');
  expect(f.d.downloader.download).toHaveBeenCalledOnce();
  expect(JSON.parse(await readFile(join(f.job.identity.installDir, '.loadkit-install.json'), 'utf8')).identity).toEqual(f.job.identity);
});
it('does not trust exit zero when verification fails', async () => {
  const f = await fixture();
  f.d.verifyAndConfigure.mockRejectedValue(new Error('bad files SECRET'));
  await expect(f.executor.start(f.job.id, 'owner')).rejects.toThrow('could not finish');
  expect(f.d.journal.list()[0].state).toBe('failed');
});
it('rejects changed builds and unknown owners before touching game files', async () => {
  const f = await fixture();
  await expect(f.executor.start(f.job.id, 'different-owner')).rejects.toThrow('not found');
  f.d.downloader.info.mockResolvedValue({ ...f.info, buildId: 'fallback-build' });
  await expect(f.executor.start(f.job.id, 'owner')).rejects.toThrow();
  expect(f.d.downloader.download).not.toHaveBeenCalled();
  expect(await readdir(f.dir)).toEqual(['journal.json']);
});
it('refuses to take over an existing external installation', async () => {
  const f = await fixture();
  await mkdir(f.job.identity.installDir, { recursive: true });
  await writeFile(join(f.job.identity.installDir, 'save.dat'), 'keep');
  await expect(f.executor.start(f.job.id, 'owner')).rejects.toThrow();
  expect(f.d.downloader.download).not.toHaveBeenCalled();
  expect(await readFile(join(f.job.identity.installDir, 'save.dat'), 'utf8')).toBe('keep');
});
it('holds its slot through cancellation and resumes the same partial folder', async () => {
  const f = await fixture();
  let started!: () => void;
  const downloading = new Promise<void>(resolve => { started = resolve; });
  f.d.downloader.download.mockImplementation(async (...args: unknown[]) => {
    const options = args[0] as { signal: AbortSignal };
    started();
    await new Promise<void>((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
  });
  const first = f.executor.start(f.job.id, 'owner');
  const rejection = expect(first).rejects.toMatchObject({ code: 'cancelled' });
  await downloading;
  await expect(f.executor.start(f.job.id, 'owner')).rejects.toThrow('already running');
  await f.executor.cancel(f.job.id); await rejection;
  expect(f.d.journal.list()[0].state).toBe('canceled');
  f.d.downloader.download.mockResolvedValue(undefined);
  expect((await f.executor.start(f.job.id, 'owner')).attempt).toBe(2);
});
it('requires bounded size facts and includes staging overhead', () => {
  expect(gogRequiredBytes({ size: { '*': { download_size: 3, disk_size: 4 }, 'en-US': { download_size: 5, disk_size: 6 } } }, 'en-US')).toBe(1024 ** 3 + 18);
  expect(() => gogRequiredBytes({ size: { '*': { download_size: 1, disk_size: 2 }, de: { download_size: 1, disk_size: 2 } } }, 'en-US')).toThrow('unknown');
});
it('runs the executor through real subprocesses, auth files and file verification', async () => {
  const { createHash } = await import('node:crypto');
  const { createGogDownloader } = await import('../gog/downloader');
  const f = await fixture(), script = join(f.dir, 'gog-fixture.cjs');
  await writeFile(script, `const fs=require('fs'),path=require('path');const args=process.argv.slice(2);const auth=JSON.parse(fs.readFileSync(args[args.indexOf('--auth-config-path')+1]));if(auth['46899977096215655'].user_id!=='42')process.exit(2);if(args.includes('info'))process.stdout.write(JSON.stringify(${JSON.stringify(f.info)}));else{const root=args[args.indexOf('--path')+1];fs.writeFileSync(path.join(root,'Fixture.app','game.bin'),'fixture-game-content');}`);
  const downloader = createGogDownloader({ executable: process.execPath, sha256: createHash('sha256').update(await readFile(process.execPath)).digest('hex'), revision: GOGDL_REVISION, prefixArgs: [script] }, join(f.dir, 'backend'));
  const verifyAndConfigure = async () => {
    expect(await readFile(join(f.job.identity.installDir, 'game.bin'), 'utf8')).toBe('fixture-game-content');
    return { kind: 'native' as const, executable: join(f.job.identity.installDir, 'game.bin'), args: [], workingDir: f.job.identity.installDir, confidence: 'not-launched' as const };
  };
  const executor = createGogInstallExecutor({ ...f.d, downloader, verifyAndConfigure });
  expect((await executor.start(f.job.id, 'owner')).state).toBe('ready');
  expect(await readdir(join(f.dir, 'backend', f.job.id))).toEqual([]);
});

it('accepts cancellation while acquiring the shared mutation lease and retains it until cleanup', async () => {
  const f = await fixture();
  let unlock!: () => void;
  const waiting = new Promise<void>(resolve => { unlock = resolve; });
  let held = false;
  const withMutation = vi.fn(async (_id: string, operation: () => Promise<InstallJob>) => {
    held = true;
    try { await waiting; return await operation(); } finally { held = false; }
  });
  const executor = createGogInstallExecutor({ ...f.d, withMutation });
  const result = executor.start(f.job.id, 'owner');
  const outcome = result.catch(error => error);
  const called = withMutation.mock.calls.length;
  const canceled = executor.cancel(f.job.id);
  const wasHeld = held; unlock(); await canceled; const error = await outcome;
  expect(called).toBe(1); expect(wasHeld).toBe(true); expect(error).toMatchObject({ code: 'cancelled' });
  expect(held).toBe(false); expect(f.d.downloader.download).not.toHaveBeenCalled();
});
