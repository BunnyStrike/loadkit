import { open, realpath, stat } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import type { InstallJob } from '../game-install/journal';
import type { VerifiedContent } from '../runtime/paths';
import { hasWindowsExecutable, verifiedRelative } from '../gog/verify-install';

export class ContentChangedError extends Error {
  constructor() { super('The game was changed outside Loadkit. Verify it before playing.'); this.name = 'ContentChangedError'; }
}

async function readHeader(path: string) {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

/** Verify an Epic install folder against Legendary's installed record and return a umu route.
 *  Proves a launch route exists; observed compatibility still needs a hardware run. */
export async function verifyEpicInstall(job: InstallJob,
  record: { install_path: string; executable: string; version: string; platform: string } | null): Promise<VerifiedContent & { kind: 'umu' }> {
  const i = job.identity;
  if (i.store !== 'epic') throw new Error('Unqualified launch route.');
  if (!record) throw new Error('The game is not installed.');
  if (record.install_path !== i.installDir) throw new Error('Install location changed.');
  if (await realpath(i.installDir) !== i.installDir) throw new Error('Install location changed.');
  if (record.version !== i.buildId) throw new ContentChangedError();
  if (!record.platform.startsWith('Win')) throw new Error('The Windows launch target could not be verified.');
  // Lexical check first so an escaping path reports "outside" even when the target does not exist.
  const lexical = relative(i.installDir, resolve(i.installDir, record.executable.replaceAll('\\', '/')));
  if (lexical === '' || lexical === '..' || lexical.startsWith('../') || lexical.startsWith('/'))
    throw new Error('Launch target points outside the game.');
  const executable = await verifiedRelative(i.installDir, record.executable);
  const file = await stat(executable);
  if (!file.isFile() || !hasWindowsExecutable(await readHeader(executable)))
    throw new Error('The Windows launch target could not be verified.');
  return { kind: 'umu', executable, args: [], workingDir: dirname(executable), confidence: 'not-launched' };
}
