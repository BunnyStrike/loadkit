// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { hasMacArm64, verifyNativeMacGogInstall } from './verify-install';
import type { InstallJob } from '../game-install/journal';
import { GOGDL_REVISION } from './preflight';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gog-verify-'))); dirs.push(root);
  const id = randomUUID(), installDir = join(root, 'Game.app'), stateRoot = join(root, 'state');
  const metadataDir = join(installDir, 'Contents', 'Resources'), binaryDir = join(installDir, 'Contents', 'MacOS');
  const manifestDir = join(stateRoot, id, 'heroic_gogdl', 'manifests');
  await Promise.all([metadataDir, binaryDir, manifestDir].map(path => mkdir(path, { recursive: true })));
  const executable = join(binaryDir, 'Game'), infoPath = join(metadataDir, 'goggame-123.info'), manifestPath = join(manifestDir, '123');
  const binary = Buffer.alloc(32); binary.writeUInt32LE(0xfeedfacf); binary.writeUInt32LE(0x0100000c, 4);
  await writeFile(executable, binary, { mode: 0o700 });
  const launchInfo = { gameId: '123', playTasks: [{ isPrimary: true, path: 'Contents/MacOS/Game', arguments: [] }] };
  const manifest = { baseProductId: '123', buildId: 'build-a', installDirectory: 'Game.app', HGLInstallLanguage: 'en-US', HGLdlcs: [] };
  await writeFile(infoPath, JSON.stringify(launchInfo)); await writeFile(manifestPath, JSON.stringify(manifest));
  const job: InstallJob = { id, state: 'verifying', attempt: 1, updatedAt: new Date().toISOString(), identity: { loadkitUserId: 'owner', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture Game', buildId: 'build-a', contentPlatform: 'osx', language: 'en-US', installDir,
    storage: { path: root, anchor: root, device: 1 }, backendRevision: GOGDL_REVISION, runtimeProfile: 'native-arm64' } };
  const downloader = { verify: vi.fn(async () => {}), discover: vi.fn(async () => undefined), info: vi.fn(async () => undefined), download: vi.fn(async () => {}), recover: vi.fn(async () => {}) };
  const options = { jobId: id, request: {}, credentials: { accessToken: 'fixture', refreshToken: 'fixture', userId: '42', expiresAt: Date.now()+3600000 }, signal: new AbortController().signal, saveCredentials: async () => {} };
  return { root, job, stateRoot, downloader, options, executable, infoPath, manifestPath, manifest, launchInfo };
}
it('checks the exact build, backend verification, contained executable and ARM architecture', async () => {
  const f = await fixture();
  expect(await verifyNativeMacGogInstall(f.job, f.stateRoot, f.downloader, f.options)).toEqual({ executable: f.executable, args: [], workingDir: f.job.identity.installDir, confidence: 'not-launched' });
  expect(f.downloader.verify).toHaveBeenCalledWith(f.options, f.job.identity.installDir);
});
it('rejects a fallback build before asking the backend to repair files', async () => {
  const f = await fixture();
  await writeFile(f.manifestPath, JSON.stringify({ ...f.manifest, buildId: 'different' }));
  await expect(verifyNativeMacGogInstall(f.job, f.stateRoot, f.downloader, f.options)).rejects.toThrow('does not match');
  expect(f.downloader.verify).not.toHaveBeenCalled();
});
it('does not accept a changed manifest during repair', async () => {
  const f = await fixture();
  f.downloader.verify.mockImplementation(async () => { await writeFile(f.manifestPath, '{}'); });
  await expect(verifyNativeMacGogInstall(f.job, f.stateRoot, f.downloader, f.options)).rejects.toThrow('changed during');
});
it('does not treat a Mac label as proof of ARM support', async () => {
  const f = await fixture(); const binary = await readFile(f.executable); binary.writeUInt32LE(0x01000007, 4); await writeFile(f.executable, binary);
  await expect(verifyNativeMacGogInstall(f.job, f.stateRoot, f.downloader, f.options)).rejects.toThrow('different Mac runtime');
});
it('rejects launch paths outside the installed game', async () => {
  const f = await fixture();
  await writeFile(f.infoPath, JSON.stringify({ ...f.launchInfo, playTasks: [{ isPrimary: true, path: '/bin/sh' }] }));
  await expect(verifyNativeMacGogInstall(f.job, f.stateRoot, f.downloader, f.options)).rejects.toThrow('outside the game');
});
it('accepts an ARM member of a universal binary and rejects truncated headers', () => {
  const fat = Buffer.alloc(48); fat.writeUInt32BE(0xcafebabe); fat.writeUInt32BE(2, 4); fat.writeUInt32BE(0x01000007, 8); fat.writeUInt32BE(0x0100000c, 28);
  expect(hasMacArm64(fat)).toBe(true); expect(hasMacArm64(fat.subarray(0, 12))).toBe(false); expect(hasMacArm64(Buffer.alloc(4))).toBe(false);
});
