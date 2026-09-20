import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { InstallJob } from './journal';
import { UMU_CONFIGURATION_HASH, UMU_PROTON, UMU_RUNTIME_PROFILE, managedUmuEnvironment } from '../runtime/umu';

type Child = { once(event: 'spawn' | 'error', cb: (...args: unknown[]) => void): unknown; unref(): void };
interface Dependencies {
  spawn(command: string, args: string[], options: { cwd: string; detached: true; stdio: 'ignore'; shell: false; env?: NodeJS.ProcessEnv }): Child;
  env?: NodeJS.ProcessEnv;
}
function contained(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix !== '' && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('../');
}
export type ManagedLaunchResult = { ok: true } | { ok: false; reason: 'not-found' | 'invalid-route' | 'open-failed' };

async function trustedFile(path: string, expected: string, executable: boolean) {
  const file = await lstat(path);
  return file.isFile() && !file.isSymbolicLink() && file.size > 0 && file.size <= 2 * 1024 * 1024
    && (!executable || !!(file.mode & 0o111))
    && createHash('sha256').update(await readFile(path)).digest('hex') === expected;
}

/** Rechecks every persisted path immediately before launch. The route was derived from verified
 * GOG metadata, but files and symlinks can change after installation.
 */
export async function launchManagedGogGame(job: InstallJob | undefined, d: Dependencies): Promise<ManagedLaunchResult> {
  if (!job || job.state !== 'ready' || !job.launch) return { ok: false, reason: 'not-found' };
  let executable: string;
  let workingDir: string;
  let command: string;
  let args: string[];
  let env: NodeJS.ProcessEnv | undefined;
  try {
    const installDir = await realpath(job.identity.installDir);
    executable = await realpath(job.launch.executable);
    workingDir = await realpath(job.launch.workingDir);
    if (installDir !== job.identity.installDir || executable !== job.launch.executable || workingDir !== job.launch.workingDir
      || !contained(installDir, executable)
      || (workingDir !== installDir && !contained(installDir, workingDir))) return { ok: false, reason: 'invalid-route' };
    const [execFile, workDir] = await Promise.all([lstat(executable), lstat(workingDir)]);
    if (!execFile.isFile() || execFile.isSymbolicLink() || (job.launch.kind !== 'umu' && !(execFile.mode & 0o111))
      || !workDir.isDirectory() || workDir.isSymbolicLink()) return { ok: false, reason: 'invalid-route' };
    command = executable; args = job.launch.args;
    if (job.launch.kind === 'umu') {
      const route = job.launch;
      if (job.identity.runtimeProfile !== UMU_RUNTIME_PROFILE || route.configurationHash !== UMU_CONFIGURATION_HASH
        || route.prefixPath !== `${installDir}.loadkit-prefix`) return { ok: false, reason: 'invalid-route' };
      const runtimeRoot = await realpath(dirname(route.protonPath));
      const runner = await realpath(route.runnerPath), protonRoot = await realpath(route.protonPath);
      const proton = await realpath(join(protonRoot, 'proton'));
      const prefix = await realpath(route.prefixPath), dataRoot = await realpath(route.dataRoot), cacheRoot = await realpath(route.cacheRoot);
      const runtimeMarker = JSON.parse(await readFile(join(protonRoot, '.loadkit-runtime.json'), 'utf8')) as Record<string, unknown>;
      if (runner !== route.runnerPath || protonRoot !== route.protonPath || prefix !== route.prefixPath
        || dataRoot !== route.dataRoot || cacheRoot !== route.cacheRoot || !contained(runtimeRoot, runner)
        || !contained(runtimeRoot, protonRoot) || !contained(runtimeRoot, dataRoot) || !contained(runtimeRoot, cacheRoot)
        || runtimeMarker.product !== 'loadkit-managed-umu-proton' || runtimeMarker.archiveSha256 !== UMU_PROTON.archiveSha256
        || !await trustedFile(runner, route.runnerSha256, true) || !await trustedFile(proton, route.protonSha256, true))
        return { ok: false, reason: 'invalid-route' };
      const [prefixFile, protonDir, dataDir, cacheDir] = await Promise.all([
        lstat(prefix), lstat(protonRoot), lstat(dataRoot), lstat(cacheRoot),
      ]);
      if (!prefixFile.isDirectory() || prefixFile.isSymbolicLink() || !protonDir.isDirectory() || protonDir.isSymbolicLink()
        || !dataDir.isDirectory() || dataDir.isSymbolicLink() || !cacheDir.isDirectory() || cacheDir.isSymbolicLink())
        return { ok: false, reason: 'invalid-route' };
      command = runner; args = [executable, ...route.args];
      env = managedUmuEnvironment(d.env ?? process.env, { dataRoot, cacheRoot, protonPath: protonRoot,
        prefixPath: prefix, storageRoot: job.identity.storage.path, gameId: job.identity.gameId });
    }
  } catch { return { ok: false, reason: 'invalid-route' }; }
  try {
    await new Promise<void>((resolve, reject) => {
      const options = { cwd: workingDir, detached: true as const, stdio: 'ignore' as const, shell: false as const, ...(env ? { env } : {}) };
      const child = d.spawn(command, args, options);
      child.once('spawn', () => { child.unref(); resolve(); });
      child.once('error', reject);
    });
    return { ok: true };
  } catch { return { ok: false, reason: 'open-failed' }; }
}
