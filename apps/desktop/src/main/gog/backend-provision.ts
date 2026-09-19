import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GogBackendArtifact } from './downloader';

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

/** Provision a source-pinned gogdl binary without trusting an existing path or a network
 * response. The old file stays in place until the complete replacement passes SHA-256.
 */
export async function ensureGogBackend(root: string, artifact: ReleaseArtifact,
  fetcher: Fetch = globalThis.fetch as unknown as Fetch): Promise<GogBackendArtifact> {
  if (!/^[a-f0-9]{64}$/.test(artifact.sha256) || !/^[a-f0-9]{40}$/.test(artifact.revision)
    || !artifact.url.startsWith('https://')) throw new Error('The GOG download backend is not qualified.');
  const directory = join(root, artifact.revision);
  const executable = join(directory, 'gogdl');
  if (await matches(executable, artifact.sha256)) return { executable, sha256: artifact.sha256, revision: artifact.revision };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `gogdl.${randomUUID()}.tmp`);
  try {
    const response = await fetcher(artifact.url);
    if (!response.ok) throw new Error('The GOG download backend could not be downloaded.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BACKEND_BYTES
      || createHash('sha256').update(bytes).digest('hex') !== artifact.sha256)
      throw new Error('The GOG download backend could not be verified.');
    await writeFile(temp, bytes, { mode: 0o700, flag: 'wx' });
    await chmod(temp, 0o700);
    await rename(temp, executable);
    if (!await matches(executable, artifact.sha256)) throw new Error('The GOG download backend could not be verified.');
    return { executable, sha256: artifact.sha256, revision: artifact.revision };
  } finally { await rm(temp, { force: true }); }
}
