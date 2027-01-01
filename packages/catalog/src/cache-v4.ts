import { CacheTransportFailureV3, fetchManifestV3, type ManifestSourceV3 } from "./cache-v3";
import { fetchCatalogV3 } from "./cache-v3/transport";
import { manifestBytesV3, manifestEtagV3 } from "./protocol-v3";
import { MANIFEST_MAX_BYTES_V4, MANIFEST_PATH_V4, manifestEtagV4, parseManifestV4, type ExtraV4, type ManifestV4 } from "./protocol-v4";

/**
 * Reads the protocol 4 catalog for a `CatalogCacheV3`: the core goes through that cache's unchanged checks and
 * storage, and the extras go to `onExtras`. Falls back to protocol 3 when protocol 4 is missing, malformed,
 * failing or stalled, so trouble there never holds up a core release or a revocation. Both carry the same signed core, so the fallback weakens nothing; only the extras are absent.
 *
 * `onExtras` gets every extra, known or not, still unverified, each time the server confirms them, and an
 * empty list when protocol 4 could not be used. It must not throw.
 */
export function manifestSourceV4(options: { onExtras: (extras: readonly ExtraV4[]) => void }): ManifestSourceV3 {
  let held: { etag: string; coreEtag: string; extras: readonly ExtraV4[] } | null = null;
  const fallBack: ManifestSourceV3 = (input) => {
    options.onExtras([]);
    return fetchManifestV3(input);
  };
  return async (input) => {
    const { catalogOrigin, etag: wanted, ...rest } = input;
    // Ask conditionally only when this exact core is what the cache still holds.
    const condition = held && held.coreEtag === wanted ? held : null;
    let response;
    try {
      response = await fetchCatalogV3({ ...rest, url: catalogOrigin + MANIFEST_PATH_V4, limit: MANIFEST_MAX_BYTES_V4, etag: condition?.etag });
    } catch (error) {
      // The caller gave up (quit, or the whole refresh ran out of time): that is not protocol 4's failure.
      if (input.signal.aborted || !(error instanceof CacheTransportFailureV3)) throw error;
      return fallBack(input);
    }
    if (response.status === 304) {
      options.onExtras(condition!.extras);
      return { status: 304, bytes: null, etag: wanted! };
    }
    let manifest: ManifestV4;
    try { manifest = parseManifestV4(response.bytes!); }
    catch { return fallBack(input); }
    const coreEtag = await manifestEtagV3(manifest.core);
    held = { etag: await manifestEtagV4(manifest), coreEtag, extras: manifest.extras };
    options.onExtras(manifest.extras);
    // Only the extras changed: the cache already holds this core.
    if (coreEtag === wanted) return { status: 304, bytes: null, etag: wanted };
    return { status: 200, bytes: manifestBytesV3(manifest.core), etag: coreEtag };
  };
}
