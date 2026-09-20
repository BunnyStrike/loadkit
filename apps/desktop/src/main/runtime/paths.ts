import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { InstallJob } from '../game-install/journal';
import { hasMacArm64, hasWindowsExecutable } from '../gog/verify-install';
import type { RunnerRelease } from './manifest';
import type { InstallationSelection } from './records';
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export function contained(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix !== '' && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('../');
}
export async function directory(path: string) {
  if (!isAbsolute(path) || await realpath(path) !== path || !(await lstat(path)).isDirectory()) throw new Error('The managed folder has changed.');
}
export async function regular(path: string, max = 2 * 1024 * 1024) {
  if (await realpath(path) !== path) throw new Error('The managed file has changed.');
  const file = await lstat(path);
  if (!file.isFile() || file.isSymbolicLink() || file.size <= 0 || file.size > max) throw new Error('The managed file is invalid.');
  return file;
}
export async function trustedEntrypoint(path: string, hash: string) {
  const file = await regular(path);
  if (!(file.mode & 0o111) || digest(await readFile(path)) !== hash) throw new Error('The selected runtime is damaged.');
}
export function runtimePaths(root: string, job: InstallJob, release: RunnerRelease, selection: InstallationSelection) {
  const componentRoot = selection.layout === 'legacy' ? root : join(root, 'components', selection.manifestDigest);
  const slot = join(root, 'installations', job.id, String(selection.generation));
  const componentPaths = Object.fromEntries(release.components.map(component => [component.id,
    join(componentRoot, selection.layout === 'legacy' && component.id === 'launcher' ? `umu-${component.version}` : component.archive.root, component.entrypoint.path)]));
  return { componentRoot, componentPaths, protonRoot: join(componentRoot, release.components.find(c => c.id === 'proton')?.archive.root ?? 'none'), dataRoot: selection.layout === 'legacy' ? join(root, 'umu-data') : join(slot, 'data'),
    cacheRoot: selection.layout === 'legacy' ? join(root, 'umu-cache') : join(slot, 'cache'),
    receipt: join(slot, 'instance.json'), prefixPath: `${job.identity.installDir}.loadkit-prefix` };
}
export type VerifiedContent = Pick<NonNullable<InstallJob['launch']>, 'kind' | 'executable' | 'args' | 'workingDir' | 'confidence'>;
export async function verifyContent(job: Pick<InstallJob, 'id' | 'identity'> & { launch?: VerifiedContent }, release: RunnerRelease) {
  const i = job.identity, launch = job.launch;
  if (!launch || launch.kind !== release.adapterId || (i.contentPlatform === 'osx' ? 'macos' : i.contentPlatform) !== release.content.os) throw new Error('Invalid game route.');
  await directory(i.storage.path); await directory(i.storage.anchor); await directory(i.installDir);
  if (dirname(i.installDir) !== i.storage.path || (await lstat(i.storage.path)).dev !== i.storage.device
    || (await lstat(i.storage.anchor)).dev !== i.storage.device
    || (i.storage.anchor !== i.storage.path && !contained(i.storage.anchor, i.storage.path))) throw new Error('The game drive has changed.');
  const marker = join(i.installDir, '.loadkit-install.json'); await regular(marker, 128 * 1024);
  const saved = JSON.parse(await readFile(marker, 'utf8'));
  if (saved.id !== job.id || JSON.stringify(saved.identity) !== JSON.stringify(i)) throw new Error('The game belongs to another installation.');
  if (!contained(i.installDir, launch.executable) || (launch.workingDir !== i.installDir && !contained(i.installDir, launch.workingDir))) throw new Error('Invalid game route.');
  await directory(launch.workingDir); const file = await regular(launch.executable, Number.MAX_SAFE_INTEGER);
  const handle = await open(launch.executable, 'r'), header = Buffer.alloc(4096);
  let bytesRead: number;
  try { ({ bytesRead } = await handle.read(header, 0, header.length, 0)); } finally { await handle.close(); }
  const bytes = header.subarray(0, bytesRead);
  if (release.adapterId === 'native' ? !(file.mode & 0o111) || !hasMacArm64(bytes) : !hasWindowsExecutable(bytes)) throw new Error('The game executable does not match the selected runner.');
}
