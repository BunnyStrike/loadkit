import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_MOD_ARCHIVE_BYTES } from '@rig/catalog/mods-format';
import type { ModRelease } from '../../shared/mods';
import { downloadPinned, type OriginDownloadDeps } from '../apply/origin-download';

/** The one thing the person is told when a download is not the pinned file or is not there at all. */
export const DOWNLOAD_REFUSAL = "The download changed or isn't available. Loadkit didn't install anything.";
/** `changed` and `unavailable` mean the publisher's file cannot be trusted right now; nothing was kept. */
export class ModDownloadError extends Error {
  constructor(
    message: string,
    readonly kind: 'changed' | 'unavailable' | 'canceled' | 'failed',
  ) {
    super(message);
    this.name = 'ModDownloadError';
  }
}

/** Fetches a release from its publisher's URL into Loadkit's private folder. The pinned size and
 *  SHA-256 are checked while streaming; nothing is kept unless both match. Link-only: the bytes come
 *  from the publisher to this machine and are never uploaded or mirrored. */
export async function downloadModArchive(
  release: ModRelease,
  directory: string,
  deps: Pick<OriginDownloadDeps, 'fetchHttps' | 'signal' | 'timeoutMs'> = {},
): Promise<string> {
  if (new URL(release.downloadUrl).protocol !== 'https:') throw new Error('Mod downloads must use https');
  if (!Number.isSafeInteger(release.archive.bytes) || release.archive.bytes < 1 || release.archive.bytes > MAX_MOD_ARCHIVE_BYTES)
    throw new Error('Mod downloads are limited to 512 MiB');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // One download at a time: anything here is left over from an interrupted one.
  for (const name of await readdir(directory)) await rm(join(directory, name), { recursive: true, force: true });
  const target = join(directory, `${randomUUID()}.${release.archive.format}`);
  try {
    await downloadPinned(
      { url: release.downloadUrl, sha256: release.archive.sha256, byteLength: release.archive.bytes },
      target,
      // Generous for slow connections; the user can cancel at any time.
      { timeoutMs: 60 * 60 * 1000, ...deps, maxBytes: release.archive.bytes },
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'hash-mismatch' || code === 'size-mismatch' || code === 'too-large') throw new ModDownloadError(DOWNLOAD_REFUSAL, 'changed');
    if (deps.signal?.aborted) throw new ModDownloadError('Download canceled.', 'canceled');
    if (code === 'http-status') throw new ModDownloadError(DOWNLOAD_REFUSAL, 'unavailable');
    throw new ModDownloadError(`${release.title} could not be downloaded. Check your connection, or use a file you downloaded.`, 'failed');
  }
  return target;
}
