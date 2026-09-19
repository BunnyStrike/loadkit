// @vitest-environment node
import { mkdtemp, mkdir, realpath, rm, writeFile, chmod, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import type { InstallJob } from './journal';
import { launchManagedGogGame } from './launch';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-managed-launch-'))); dirs.push(root);
  const installDir = join(root, 'Fixture.app'), workingDir = join(installDir, 'Contents', 'MacOS');
  const executable = join(workingDir, 'game');
  await mkdir(workingDir, { recursive: true }); await writeFile(executable, 'game'); await chmod(executable, 0o700);
  const job = { id: crypto.randomUUID(), state: 'ready', attempt: 1, updatedAt: new Date().toISOString(),
    identity: { loadkitUserId: 'owner', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture', buildId: 'b',
      contentPlatform: 'osx', language: 'en-US', installDir, storage: { path: root, anchor: root, device: 1 }, backendRevision: 'r', runtimeProfile: 'native-arm64' },
    launch: { executable, args: ['--fullscreen'], workingDir, confidence: 'not-launched' } } as InstallJob;
  return { root, executable, workingDir, job };
}
it('launches the verified route directly with no shell and detaches it', async () => {
  const f = await fixture(), child = { once: vi.fn((event: string, cb: () => void) => { if (event === 'spawn') queueMicrotask(cb); return child; }), unref: vi.fn() };
  const spawn = vi.fn(() => child);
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
