import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { MAX_DOWNLOAD_BYTES, hostedDownloadDescriptorV2Schema, originDownloadDescriptorV2Schema, type HostedDownloadV2, type OriginDownloadV2 } from '@rig/catalog/catalog-format-v2';
import { fetchHttpsOnly } from '../fetch-https';

/**
 * Downloads a signed-catalog "origin" file: bytes we never host, fetched from the third-party URL
 * the operator reviewed and signed. Integrity comes ONLY from the signed SHA-256 (and byteLength when
 * pinned), never from where the bytes were served. The body is streamed to a temp file beside the
 * target with a hard byte cap, hashed as it arrives, and published by atomic rename only after the
 * digest (and size) match. Any failure deletes the temp file; the target path is never written
 * with unverified bytes, and there is no fallback to an unpinned download.
 */
export type OriginFailure =
  | 'invalid-descriptor' | 'not-https' | 'http-status' | 'no-body' | 'too-large' | 'size-mismatch' | 'hash-mismatch' | 'network';
export class OriginDownloadError extends Error {
  constructor(readonly code: OriginFailure, message: string) { super(message); this.name = 'OriginDownloadError'; }
}
export interface OriginDownloadDeps {
  fetchHttps?: (url: string, timeoutMs: number, signal?: AbortSignal) => Promise<Response>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam; production uses the catalog-wide MAX_DOWNLOAD_BYTES. */
  maxBytes?: number;
  /** Test seam for the temp file name. */
  tempName?: string;
}
export interface OriginDownloadResult { path: string; byteLength: number; sha256: string }

export async function downloadVerifiedOrigin(
  descriptor: OriginDownloadV2,
  targetPath: string,
  deps: OriginDownloadDeps = {},
): Promise<OriginDownloadResult> {
  const parsed = originDownloadDescriptorV2Schema.safeParse(descriptor);
  if (!parsed.success) throw new OriginDownloadError('invalid-descriptor', 'origin download descriptor is not valid');
  const { originUrl, sha256, byteLength } = parsed.data;
  if (new URL(originUrl).protocol !== 'https:') throw new OriginDownloadError('not-https', 'origin download URL must be https');
  return downloadPinned({ url: originUrl, sha256, byteLength }, targetPath, deps);
}

/** A hosted signed-catalog file: served from the catalog's own origin at the signed canonical
 *  `downloadPath`, trusted only because its bytes match the signed SHA-256 and byteLength. */
export async function downloadVerifiedHosted(
  descriptor: HostedDownloadV2,
  catalogOrigin: string,
  targetPath: string,
  deps: OriginDownloadDeps = {},
): Promise<OriginDownloadResult> {
  const parsed = hostedDownloadDescriptorV2Schema.safeParse(descriptor);
  if (!parsed.success) throw new OriginDownloadError('invalid-descriptor', 'hosted download descriptor is not valid');
  let url: URL;
  try { url = new URL(parsed.data.downloadPath, catalogOrigin); } catch { throw new OriginDownloadError('invalid-descriptor', 'hosted download origin is not valid'); }
  if (url.protocol !== 'https:') throw new OriginDownloadError('not-https', 'hosted download URL must be https');
  if (url.origin !== new URL(catalogOrigin).origin) throw new OriginDownloadError('invalid-descriptor', 'hosted download is not on the catalog origin');
  return downloadPinned({ url: url.href, sha256: parsed.data.sha256, byteLength: parsed.data.byteLength }, targetPath, deps);
}

export async function downloadPinned(
  pinned: { url: string; sha256: string; byteLength?: number },
  targetPath: string,
  deps: OriginDownloadDeps,
): Promise<OriginDownloadResult> {
  const { url: originUrl, sha256, byteLength } = pinned;
  const cap = Math.min(byteLength ?? Infinity, deps.maxBytes ?? MAX_DOWNLOAD_BYTES);
  const fetchHttps = deps.fetchHttps ?? fetchHttpsOnly;

  const temp = join(dirname(targetPath), deps.tempName ?? `.${basename(targetPath)}.${randomBytes(6).toString('hex')}.part`);
  let handle: fs.FileHandle | undefined;
  let created = false; // only delete a temp file this call created
  let body: ReadableStream<Uint8Array> | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let finished = false;
  try {
    let res: Response;
    try {
      res = await fetchHttps(originUrl, deps.timeoutMs ?? 600_000, deps.signal);
    } catch (error) {
      throw new OriginDownloadError('network', error instanceof Error ? error.message : 'origin download failed');
    }
    // fetchHttpsOnly already refuses every non-https hop; checked again on the final URL as defence in depth.
    if (res.url && new URL(res.url).protocol !== 'https:') throw new OriginDownloadError('not-https', 'origin download redirected away from https');
    if (!res.ok) throw new OriginDownloadError('http-status', `origin download failed (${res.status})`);
    body = res.body;
    if (!res.body) throw new OriginDownloadError('no-body', 'origin download had no body');
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > cap) {
      await res.body.cancel();
      throw new OriginDownloadError('too-large', 'origin download exceeds the allowed size');
    }

    handle = await fs.open(temp, 'wx', 0o600);
    created = true;
    const hash = createHash('sha256');
    let received = 0;
    reader = res.body.getReader();
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        throw new OriginDownloadError('network', error instanceof Error ? error.message : 'origin download failed');
      }
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > cap) {
        await reader.cancel().catch(() => undefined);
        throw new OriginDownloadError('too-large', 'origin download exceeds the allowed size');
      }
      hash.update(chunk.value);
      await handle.write(chunk.value);
    }
    await handle.close();
    handle = undefined;
    finished = true;

    if (byteLength !== undefined && received !== byteLength) throw new OriginDownloadError('size-mismatch', 'origin download size does not match the signed catalog');
    const digest = hash.digest('hex');
    if (digest !== sha256) throw new OriginDownloadError('hash-mismatch', 'origin download sha256 does not match the signed catalog');
    await fs.rename(temp, targetPath);
    return { path: targetPath, byteLength: received, sha256: digest };
  } catch (error) {
    // Release the connection on every failure after the response arrived.
    if (!finished) await (reader ?? body)?.cancel().catch(() => undefined);
    await handle?.close().catch(() => undefined);
    if (created) await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
