import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModRelease } from '../../shared/mods';
import { downloadPinned, type OriginDownloadDeps } from '../apply/origin-download';

/** Fetches a release from its publisher's URL into Loadkit's private folder. The pinned size and
 *  SHA-256 are checked while streaming; nothing is kept unless both match. Link-only: the bytes come
 *  from the publisher to this machine and are never uploaded or mirrored. */
export async function downloadModArchive(
  release: ModRelease,
  directory: string,
  deps: Pick<OriginDownloadDeps, 'fetchHttps' | 'signal' | 'timeoutMs'> = {},
): Promise<string> {
  if (new URL(release.downloadUrl).protocol !== 'https:') throw new Error('Mod downloads must use https');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // One download at a time: anything here is left over from an interrupted one.
  for (const name of await readdir(directory)) await rm(join(directory, name), { recursive: true, force: true });
  const target = join(directory, `${randomUUID()}.7z`);
  try {
    await downloadPinned(
      { url: release.downloadUrl, sha256: release.archive.sha256, byteLength: release.archive.bytes },
      target,
      // Generous for slow connections; the user can cancel at any time.
      { timeoutMs: 60 * 60 * 1000, ...deps, maxBytes: release.archive.bytes },
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'hash-mismatch' || code === 'size-mismatch' || code === 'too-large')
      throw new Error('The downloaded file is not the expected They Hunger release, so nothing was installed.');
    if (deps.signal?.aborted) throw new Error('Download canceled.');
    if (code === 'http-status')
      throw new Error('The publisher’s file is not available right now. Try again later, or use a file you downloaded.');
    throw new Error('They Hunger could not be downloaded. Check your connection, or use a file you downloaded.');
  }
  return target;
}
