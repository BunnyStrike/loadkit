// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, writeFile, chmod, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import type { InstallJob } from './journal';
import { launchManagedGogGame } from './launch';
import { UMU_CONFIGURATION_HASH, UMU_PROTON, UMU_RUNTIME_PROFILE } from '../runtime/umu';

const dirs: string[] = [];
type Spawn = Parameters<typeof launchManagedGogGame>[1]['spawn'];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-managed-launch-'))); dirs.push(root);
  const installDir = join(root, 'Fixture.app'), workingDir = join(installDir, 'Contents', 'MacOS');
  const executable = join(workingDir, 'game');
  await mkdir(workingDir, { recursive: true }); await writeFile(executable, 'game'); await chmod(executable, 0o700);
  const job = { id: crypto.randomUUID(), state: 'ready', attempt: 1, updatedAt: new Date().toISOString(),
    identity: { loadkitUserId: 'owner', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture', buildId: 'b',
      contentPlatform: 'osx', language: 'en-US', installDir, storage: { path: root, anchor: root, device: 1 }, backendRevision: 'r', runtimeProfile: 'native-arm64' },
    launch: { kind: 'native', executable, args: ['--fullscreen'], workingDir, confidence: 'not-launched' } } as InstallJob;
  return { root, executable, workingDir, job };
}
it('launches the verified route directly with no shell and detaches it', async () => {
  const f = await fixture(), child = { once: vi.fn((event: string, cb: () => void) => { if (event === 'spawn') queueMicrotask(cb); return child; }), unref: vi.fn() };
  const spawn = vi.fn<Spawn>(() => child as never);
  await expect(launchManagedGogGame(f.job, { spawn: spawn as never })).resolves.toEqual({ ok: true });
  expect(spawn).toHaveBeenCalledWith(f.executable, ['--fullscreen'], { cwd: f.workingDir, detached: true, stdio: 'ignore', shell: false });
  expect(child.unref).toHaveBeenCalled();
});
it('refuses a launch route that escapes or disappeared since verification', async () => {
  const f = await fixture(), spawn = vi.fn();
  await expect(launchManagedGogGame({ ...f.job, launch: { ...f.job.launch!, executable: '/bin/sh' } }, { spawn: spawn as never })).resolves.toEqual({ ok: false, reason: 'invalid-route' });
  await rm(f.executable);
  await expect(launchManagedGogGame(f.job, { spawn: spawn as never })).resolves.toEqual({ ok: false, reason: 'invalid-route' });
  expect(spawn).not.toHaveBeenCalled();
});
it('refuses a persisted executable replaced by a symlink after verification', async () => {
  const f = await fixture(), spawn = vi.fn();
  const replacement = join(f.workingDir, 'replacement');
  await writeFile(replacement, 'game'); await chmod(replacement, 0o700);
  await rm(f.executable); await symlink(replacement, f.executable);
  await expect(launchManagedGogGame(f.job, { spawn: spawn as never })).resolves.toEqual({ ok: false, reason: 'invalid-route' });
  expect(spawn).not.toHaveBeenCalled();
});

it('launches a Windows game through the exact verified umu and Proton route', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-managed-umu-launch-'))); dirs.push(root);
  const storage = join(root, 'Games'), installDir = join(storage, 'Fixture'), workingDir = join(installDir, 'bin');
  const executable = join(workingDir, 'Game.exe'), runtimeRoot = join(root, 'runtimes');
  const runnerPath = join(runtimeRoot, 'umu-1.4.4', 'umu-run'), protonPath = join(runtimeRoot, 'UMU-Proton-10.0-4');
  const proton = join(protonPath, 'proton'), prefixPath = `${installDir}.loadkit-prefix`;
  const dataRoot = join(runtimeRoot, 'umu-data'), cacheRoot = join(runtimeRoot, 'umu-cache');
  await Promise.all([workingDir, join(runtimeRoot, 'umu-1.4.4'), protonPath, prefixPath, dataRoot, cacheRoot]
    .map(path => mkdir(path, { recursive: true })));
  await writeFile(executable, 'windows-game');
  await writeFile(runnerPath, '#!/usr/bin/env python3\nrunner'); await chmod(runnerPath, 0o700);
  await writeFile(proton, '#!/usr/bin/env python3\nproton'); await chmod(proton, 0o700);
  await writeFile(join(protonPath, '.loadkit-runtime.json'), JSON.stringify({
    product: 'loadkit-managed-umu-proton', archiveSha256: UMU_PROTON.archiveSha256,
  }));
  const digest = async (path: string) => createHash('sha256').update(await import('node:fs/promises').then(fs => fs.readFile(path))).digest('hex');
  const job = { id: crypto.randomUUID(), state: 'ready', attempt: 1, updatedAt: new Date().toISOString(),
    identity: { loadkitUserId: 'owner', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture', buildId: 'b',
      contentPlatform: 'windows', language: 'en-US', installDir, storage: { path: storage, anchor: storage, device: 1 },
      backendRevision: 'r', runtimeProfile: UMU_RUNTIME_PROFILE },
    launch: { kind: 'umu', executable, args: ['--fullscreen'], workingDir, confidence: 'not-launched',
      runnerPath, runnerSha256: await digest(runnerPath), protonPath, protonSha256: await digest(proton), prefixPath,
      dataRoot, cacheRoot, configurationHash: UMU_CONFIGURATION_HASH } } as InstallJob;
  const child = { once: vi.fn((event: string, cb: () => void) => { if (event === 'spawn') queueMicrotask(cb); return child; }), unref: vi.fn() };
  const spawn = vi.fn<Spawn>(() => child as never);
  await expect(launchManagedGogGame(job, { spawn: spawn as never,
    env: { HOME: '/home/deck', PATH: '/usr/bin', LOADKIT_API_TOKEN: 'secret' } })).resolves.toEqual({ ok: true });
  expect(spawn).toHaveBeenCalledWith(runnerPath, [executable, '--fullscreen'], expect.objectContaining({
    cwd: workingDir, detached: true, stdio: 'ignore', shell: false,
    env: expect.objectContaining({ HOME: '/home/deck', WINEPREFIX: prefixPath, PROTONPATH: protonPath, STORE: 'gog' }),
  }));
  expect(spawn.mock.calls[0]?.[2].env?.LOADKIT_API_TOKEN).toBeUndefined();

  const tampered = { ...job, launch: { ...job.launch!, runnerSha256: '0'.repeat(64) } } as InstallJob;
  await expect(launchManagedGogGame(tampered, { spawn: vi.fn() as never })).resolves.toEqual({ ok: false, reason: 'invalid-route' });
});
