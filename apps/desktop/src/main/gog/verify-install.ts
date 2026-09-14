import { createHash } from 'node:crypto';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { InstallJob } from '../game-install/journal';
import type { createGogDownloader } from './downloader';

const manifestSchema = z.object({ baseProductId: z.string(), buildId: z.string(), installDirectory: z.string(), HGLInstallLanguage: z.string(), HGLdlcs: z.array(z.unknown()).max(0), dependencies: z.array(z.unknown()).max(0).optional() });
const launchInfoSchema = z.object({ gameId: z.string(), playTasks: z.array(z.object({ isPrimary: z.boolean().optional(), path: z.string().min(1), arguments: z.union([z.string(), z.array(z.string())]).optional(), workingDir: z.string().optional(), compatibilityFlags: z.array(z.unknown()).max(0).optional() })).min(1).max(50) });
async function boundedJson(path: string) {
  if ((await stat(path)).size > 4 * 1024 * 1024) throw new Error('Install metadata is too large.');
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}
function contained(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix !== '' && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('../');
}
/** Inspect Mach-O CPU declarations without launching game code. */
export function hasMacArm64(header: Buffer): boolean {
  if (header.length < 8) return false;
  if (header.readUInt32LE(0) === 0xfeedfacf) return header.readUInt32LE(4) === 0x0100000c;
  const magic = header.readUInt32BE(0);
  if (magic !== 0xcafebabe && magic !== 0xcafebabf) return false;
  const count = header.readUInt32BE(4), stride = magic === 0xcafebabf ? 32 : 20;
  if (count > 32 || header.length < 8 + count * stride) return false;
  for (let index = 0; index < count; index++) if (header.readUInt32BE(8 + index * stride) === 0x0100000c) return true;
  return false;
}
/** First verifier shape: native ARM64 Mac, generation 2, no external dependencies/DLCs.
 * This inspects the launch route; it does not claim an observed successful game launch.
 */
export async function verifyNativeMacGogInstall(job: InstallJob, stateRoot: string,
  downloader: ReturnType<typeof createGogDownloader>, options: Parameters<ReturnType<typeof createGogDownloader>['verify']>[0]) {
  const i = job.identity;
  if (i.contentPlatform !== 'osx' || i.runtimeProfile !== 'native-arm64' || options.jobId !== job.id) throw new Error('Unqualified launch route.');
  if (await realpath(i.installDir) !== i.installDir) throw new Error('Install location changed.');
  const manifestPath = join(stateRoot, job.id, 'heroic_gogdl', 'manifests', i.gameId);
  const manifest = manifestSchema.parse(await boundedJson(manifestPath));
  if (manifest.baseProductId !== i.gameId || manifest.buildId !== i.buildId || manifest.installDirectory !== basename(i.installDir)
    || manifest.HGLInstallLanguage !== i.language) throw new Error('Installed manifest does not match the selected game build.');
  const digest = createHash('sha256').update(await readFile(manifestPath)).digest('hex');
  // repair uses the exact install directory, not its parent (download appends the folder).
  await downloader.verify(options, i.installDir);
  if (createHash('sha256').update(await readFile(manifestPath)).digest('hex') !== digest) throw new Error('Installed manifest changed during verification.');
  options.signal.throwIfAborted();
  const infoPath = join(i.installDir, 'Contents', 'Resources', `goggame-${i.gameId}.info`);
  if (!contained(i.installDir, await realpath(infoPath))) throw new Error('Launch metadata points outside the game.');
  const info = launchInfoSchema.parse(await boundedJson(infoPath));
  if (info.gameId !== i.gameId) throw new Error('Launch metadata belongs to another game.');
  const primary = info.playTasks.filter(task => task.isPrimary);
  if (primary.length !== 1) throw new Error('The game needs a verified launch task.');
  const task = primary[0];
  // String argument parsing has platform-specific rules. Do not guess or pass it to a shell.
  if (typeof task.arguments === 'string' && task.arguments.trim()) throw new Error('The game needs a verified argument configuration.');
  const executable = await realpath(resolve(i.installDir, task.path));
  if (!contained(i.installDir, executable)) throw new Error('Launch target points outside the game.');
  const workingDir = await realpath(resolve(i.installDir, task.workingDir || '.'));
  if ((workingDir !== i.installDir && !contained(i.installDir, workingDir)) || !(await stat(workingDir)).isDirectory()) throw new Error('Invalid game working directory.');
  const file = await stat(executable);
  if (!file.isFile() || !(file.mode & 0o111)) throw new Error('The game executable is missing or cannot be run.');
  const handle = await open(executable, 'r');
  try {
    const buffer = Buffer.alloc(2048);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (!hasMacArm64(buffer.subarray(0, bytesRead))) throw new Error('This game needs a different Mac runtime.');
  } finally { await handle.close(); }
  return { executable, args: Array.isArray(task.arguments) ? task.arguments : [], workingDir, confidence: 'not-launched' as const };
}
