import type { AppEntry } from '@shared/types';
import { parseCatalog } from './schema';

/**
 * How long the renderer waits for the catalog before giving up and showing an error.
 *
 * The main process already bounds its own network fetch (4s) and falls back to the bundled seed,
 * so in theory this can never fire. It shipped that way, and a Steam Machine still sat on the
 * skeleton grid indefinitely: `loading` was defined as "the promise hasn't settled", which makes
 * *any* unsettled promise — a wedged IPC handler, a main process stuck before the handler is
 * registered — indistinguishable from "still loading" forever. A deadline turns an unknown hang
 * into a state the user can see and act on.
 */
export const CATALOG_TIMEOUT_MS = 10_000;

export interface CatalogLoadResult {
  entries: AppEntry[];
  /** Human-readable, shown on screen. Absent on success. */
  error?: string;
  /** Whether these entries are the live catalog or the bundled offline fallback. Undefined
   *  when the payload did not say — treated as unknown, never assumed to be `live`, because
   *  assuming live is exactly the failure this field exists to end (LOAD-20). */
  source?: 'live' | 'seed';
}

function describe(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > 0 ? msg : 'The catalog request failed.';
}

/** Load the catalog, resolving within `timeoutMs` no matter what `getCatalog` does. Never
 *  rejects: a failure is a result with an `error`, so callers cannot forget to handle one. */
export async function loadCatalogOnce(
  getCatalog: () => Promise<unknown>,
  timeoutMs: number = CATALOG_TIMEOUT_MS,
): Promise<CatalogLoadResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<CatalogLoadResult>((resolve) => {
    timer = setTimeout(
      () => resolve({
        entries: [],
        error: `The catalog didn't respond within ${Math.round(timeoutMs / 1000)} seconds.`,
      }),
      timeoutMs,
    );
  });
  // parseCatalog runs INSIDE the then so a malformed payload lands in the same catch as a
  // transport failure — both are "we have no usable catalog", and both must surface, not throw.
  // The IPC payload is `{ apps, source }` (main/index.ts's loadkit:getCatalog) — the two
  // shapes are one contract, changed together. `source` is read defensively rather than cast:
  // an unrecognised value must read as "unknown", not silently as "live".
  const request = getCatalog()
    .then((raw): CatalogLoadResult => {
      const payload = (raw ?? {}) as { apps?: unknown; source?: unknown };
      const source = payload.source === 'live' || payload.source === 'seed' ? payload.source : undefined;
      return { entries: parseCatalog(payload.apps), source };
    })
    .catch((err): CatalogLoadResult => ({ entries: [], error: describe(err) }));

  const result = await Promise.race([request, deadline]);
  clearTimeout(timer);
  return result;
}
