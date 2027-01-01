import { CacheTransportFailureV3, fetchManifestV3, type ManifestSourceV3 } from "./cache-v3";
import { fetchCatalogV3 } from "./cache-v3/transport";
import { manifestBytesV3, manifestEtagV3 } from "./protocol-v3";
import { MANIFEST_MAX_BYTES_V4, MANIFEST_PATH_V4, manifestEtagV4, parseManifestV4, type ExtraV4, type ManifestV4 } from "./protocol-v4";

/** What is left of a protocol 4 answer worth falling back from: the server has no usable protocol 4 catalog. */
const unusable = (error: unknown) =>
  error instanceof CacheTransportFailureV3 && (error.reason === "http" || error.reason === "protocol" || error.reason === "size");

/**
 * Reads the protocol 4 catalog for a `CatalogCacheV3`: the core goes through that cache's unchanged checks and
 * storage, and the extras go to `onExtras`. Falls back to protocol 3 when protocol 4 is missing or malformed.
 * Both carry the same signed core, so the fallback weakens nothing; only the extras are absent.
 *
 * `onExtras` gets every extra, known or not, still unverified, each time the server confirms them. It must not throw.
 */
export function manifestSourceV4(options: { onExtras: (extras: readonly ExtraV4[]) => void }): ManifestSourceV3 {
  let held: { etag: string; coreEtag: string; extras: readonly ExtraV4[] } | null = null;
  return async (input) => {
    const { catalogOrigin, etag: wanted, ...rest } = input;
    // Ask conditionally only when this exact core is what the cache still holds.
    const condition = held && held.coreEtag === wanted ? held : null;
    let response;
    try {
      response = await fetchCatalogV3({ ...rest, url: catalogOrigin + MANIFEST_PATH_V4, limit: MANIFEST_MAX_BYTES_V4, etag: condition?.etag });
    } catch (error) {
      if (!unusable(error)) throw error;
      return fetchManifestV3(input);
    }
    if (response.status === 304) {
      options.onExtras(condition!.extras);
      return { status: 304, bytes: null, etag: wanted! };
    }
    let manifest: ManifestV4;
    try { manifest = parseManifestV4(response.bytes!); }
    catch { return fetchManifestV3(input); }
    const coreEtag = await manifestEtagV3(manifest.core);
    held = { etag: await manifestEtagV4(manifest), coreEtag, extras: manifest.extras };
    options.onExtras(manifest.extras);
    // Only the extras changed: the cache already holds this core.
    if (coreEtag === wanted) return { status: 304, bytes: null, etag: wanted };
    return { status: 200, bytes: manifestBytesV3(manifest.core), etag: coreEtag };
  };
}
