import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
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
  const target = join(directory, `${randomUUID()}.7z`);
  try {
    await downloadPinned(
      { url: release.downloadUrl, sha256: release.archive.sha256, byteLength: release.archive.bytes },
      target,
      { timeoutMs: 10 * 60 * 1000, ...deps, maxBytes: release.archive.bytes },
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'hash-mismatch' || code === 'size-mismatch' || code === 'too-large')
      throw new Error('The downloaded file is not the expected They Hunger release, so nothing was installed.');
    throw new Error('They Hunger could not be downloaded. Check your connection, or use a file you downloaded.');
  }
  return target;
}
