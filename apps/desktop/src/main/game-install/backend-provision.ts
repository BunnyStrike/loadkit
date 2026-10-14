import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface ReleaseArtifact {
  revision: string;
  version: string;
  sha256: string;
  url: string;
}
type Fetch = (url: string) => Promise<{ ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }>;
const MAX_BACKEND_BYTES = 128 * 1024 * 1024;

async function matches(path: string, sha256: string) {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.isSymbolicLink() || file.size > MAX_BACKEND_BYTES) return false;
    return createHash('sha256').update(await readFile(path)).digest('hex') === sha256;
  } catch { return false; }
}

/** Provision a source-pinned backend binary without trusting an existing path or a network
 * response. The old file stays in place until the complete replacement passes SHA-256.
 */
export async function ensurePinnedBackend(root: string, artifact: ReleaseArtifact, fileName: string,
  fetcher: Fetch = globalThis.fetch as unknown as Fetch): Promise<{ path: string; sha256: string; revision: string }> {
  if (!/^[a-f0-9]{64}$/.test(artifact.sha256) || !/^[a-f0-9]{40}$|^[a-z][a-z0-9.-]{2,63}$/.test(artifact.revision)
    || !/^[a-z][a-z0-9_-]{0,31}$/.test(fileName) || !artifact.url.startsWith('https://'))
    throw new Error('The download component is not qualified.');
  const directory = join(root, artifact.revision);
  const executable = join(directory, fileName);
  const result = { path: executable, sha256: artifact.sha256, revision: artifact.revision };
  if (await matches(executable, artifact.sha256)) return result;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `${fileName}.${randomUUID()}.tmp`);
  try {
    const response = await fetcher(artifact.url);
    if (!response.ok) throw new Error('The download component could not be downloaded.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BACKEND_BYTES
      || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256)
      throw new Error('The download component could not be verified.');
    await writeFile(temp, bytes, { mode: 0o700, flag: 'wx' });
    await chmod(temp, 0o700);
    await rename(temp, executable);
    if (!await matches(executable, artifact.sha256)) throw new Error('The download component could not be verified.');
    return result;
  } finally { await rm(temp, { force: true }); }
}
