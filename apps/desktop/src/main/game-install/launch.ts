import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import type { InstallJob } from './journal';

type Child = { once(event: 'spawn' | 'error', cb: (...args: unknown[]) => void): unknown; unref(): void };
interface Dependencies {
  spawn(command: string, args: string[], options: { cwd: string; detached: true; stdio: 'ignore'; shell: false }): Child;
}
function contained(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix !== '' && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('../');
}
export type ManagedLaunchResult = { ok: true } | { ok: false; reason: 'not-found' | 'invalid-route' | 'open-failed' };

/** Rechecks every persisted path immediately before launch. The route was derived from verified
 * GOG metadata, but files and symlinks can change after installation.
 */
export async function launchManagedGogGame(job: InstallJob | undefined, d: Dependencies): Promise<ManagedLaunchResult> {
  if (!job || job.state !== 'ready' || !job.launch) return { ok: false, reason: 'not-found' };
  let executable: string;
  let workingDir: string;
  try {
    const installDir = await realpath(job.identity.installDir);
    executable = await realpath(job.launch.executable);
    workingDir = await realpath(job.launch.workingDir);
    if (installDir !== job.identity.installDir || executable !== job.launch.executable || workingDir !== job.launch.workingDir
      || !contained(installDir, executable)
      || (workingDir !== installDir && !contained(installDir, workingDir))) return { ok: false, reason: 'invalid-route' };
    const [execFile, workDir] = await Promise.all([lstat(executable), lstat(workingDir)]);
    if (!execFile.isFile() || execFile.isSymbolicLink() || !(execFile.mode & 0o111)
      || !workDir.isDirectory() || workDir.isSymbolicLink()) return { ok: false, reason: 'invalid-route' };
  } catch { return { ok: false, reason: 'invalid-route' }; }
  try {
    await new Promise<void>((resolve, reject) => {
      const child = d.spawn(executable, job.launch!.args, { cwd: workingDir, detached: true, stdio: 'ignore', shell: false });
      child.once('spawn', () => { child.unref(); resolve(); });
      child.once('error', reject);
    });
    return { ok: true };
  } catch { return { ok: false, reason: 'open-failed' }; }
}
