import type { ArtifactFetchResponse } from './artifact';

/** Long enough for a large patch archive on a slow link, short enough that Play can never hang on
 *  a stalled CDN: an automatic apply that times out fails, and the game launches anyway. */
export const RECIPE_DOWNLOAD_TIMEOUT_MS = 120_000;

type FetchImpl = (url: string, init: { signal: AbortSignal }) => Promise<ArtifactFetchResponse>;

/** The apply engine's only network access. Only apply calls it: status reads cached footprints and
 *  journal records, never the network (see recipeApplyStatus).
 *
 *  Deliberately no byte cache. The previous one kept every artifact for the whole session, keyed
 *  by URL alone, so memory grew without bound and a file replaced on the server kept failing its
 *  hash until restart. With status no longer downloading there is nothing for a cache to share. */
export function createRecipeFetch(fetchImpl: FetchImpl, timeoutMs = RECIPE_DOWNLOAD_TIMEOUT_MS) {
  return async (url: string): Promise<ArtifactFetchResponse> => {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    // Read the body here, under the same deadline, so the caller never awaits an unbounded stream.
    const bytes = Buffer.from(await response.arrayBuffer());
    return { ok: response.ok, status: response.status, url: response.url,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer };
  };
}
