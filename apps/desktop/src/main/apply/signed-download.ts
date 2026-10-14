import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ArtifactRef } from '../../shared/types';
import { downloadVerifiedHosted, downloadVerifiedOrigin, OriginDownloadError, type OriginDownloadDeps } from './origin-download';
import { RECIPE_DOWNLOAD_TIMEOUT_MS } from './recipe-fetch';

export interface SignedDownloaderDeps {
  /** Private directory owned by Loadkit; every download is staged here and removed afterwards. */
  stagingDir: string;
  /** The configured trust's catalogOrigin; hosted downloads must resolve to exactly this origin. */
  catalogOrigin: string;
  /** Test seam: passed to downloadVerified*; production uses fetchHttpsOnly and the catalog byte cap. */
  download?: OriginDownloadDeps;
}

/** The signed-catalog download path for the apply engine. An artifact is accepted only if it still
 *  carries the signed pin the adapter attached (`signed`); the descriptor handed to
 *  downloadVerified* is rebuilt from that pin plus the signed sha256, so a request cannot widen it.
 *  Bytes are streamed to a private staging file under the signed byte cap, hashed, and only then
 *  read back; a mismatch, oversize body, non-https hop or HTTP error throws and leaves nothing. */
export function createSignedArtifactDownloader(deps: SignedDownloaderDeps): (artifact: ArtifactRef) => Promise<Buffer> {
  return async (artifact) => {
    const signed = artifact.signed;
    if (!signed) throw new Error('Refusing to download an artifact that is not pinned by the signed catalog.');
    await fs.mkdir(deps.stagingDir, { recursive: true, mode: 0o700 });
    const target = join(deps.stagingDir, `${randomUUID()}.download`);
    const options: OriginDownloadDeps = { timeoutMs: RECIPE_DOWNLOAD_TIMEOUT_MS, ...deps.download };
    try {
      if (signed.kind === 'origin') {
        await downloadVerifiedOrigin({ kind: 'origin', artifact: signed.artifact, originUrl: artifact.originUrl, sha256: artifact.sha256,
          ...(signed.byteLength !== undefined ? { byteLength: signed.byteLength } : {}) }, target, options);
      } else {
        await downloadVerifiedHosted({ artifact: signed.artifact, deliveryId: signed.deliveryId, sha256: artifact.sha256,
          byteLength: signed.byteLength, downloadPath: signed.downloadPath }, deps.catalogOrigin, target, options);
      }
      return await fs.readFile(target);
    } catch (error) {
      if (error instanceof OriginDownloadError) {
        const mismatch = ['hash-mismatch', 'size-mismatch', 'too-large'].includes(error.code);
        throw new Error(mismatch ? `The download did not match the signed catalog (${error.code}). Nothing was changed.`
          : `The download could not be completed (${error.code}). Nothing was changed.`);
      }
      throw error;
    } finally {
      await fs.rm(target, { force: true }).catch(() => undefined);
    }
  };
}
