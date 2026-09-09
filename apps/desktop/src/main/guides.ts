import type { GuideEntry, GuidesResult } from '../shared/types';

// Baked into every shipped binary — installed clients keep calling it forever, so this stays on
// the brand-owned domain, not the fleet's internal one. Same rule as the catalog feed.
const DEFAULT_URL = process.env.LOADKIT_GUIDES_URL ?? 'https://api.getloadkit.com/api/v1/guides';
const TIMEOUT_MS = 4000;

/** Shape written to disk. Versioned so a future field change can be detected rather than
 *  half-read: an unrecognised version is treated as no cache at all. */
export interface GuidesCacheFile { version: 1; fetchedAt: number; guides: GuideEntry[] }

export const GUIDES_CACHE_VERSION = 1;

function isGuide(v: unknown): v is GuideEntry {
  const g = v as GuideEntry | null;
  return !!g && typeof g === 'object'
    && typeof g.slug === 'string' && g.slug !== ''
    && typeof g.title === 'string' && g.title !== ''
    && typeof g.body === 'string' && g.body !== '';
}

/** Parse a cache file, or null when there isn't a usable one. Never throws. */
export function parseGuidesCache(raw: string): GuidesCacheFile | null {
  try {
    const v: unknown = JSON.parse(raw);
    const f = v as Partial<GuidesCacheFile>;
    if (!f || f.version !== GUIDES_CACHE_VERSION) return null;
    if (typeof f.fetchedAt !== 'number' || !Number.isFinite(f.fetchedAt)) return null;
    if (!Array.isArray(f.guides)) return null;
    const guides = f.guides.filter(isGuide);
    return { version: GUIDES_CACHE_VERSION, fetchedAt: f.fetchedAt, guides };
  } catch {
    return null;
  }
}

/**
 * Fetch the live guides feed. Throws on non-200, timeout, a malformed body, or a feed that
 * reports itself `degraded` — the caller turns any throw into "serve what we cached".
 *
 * `degraded` is load-bearing and not optional politeness. The feed fails OPEN on its own errors
 * (a missing table after a skipped migration, a DB outage): it answers 200 with an empty list
 * rather than 500ing. Without the flag that response is byte-identical to "there are genuinely
 * no guides", so this function would return success with zero guides and `loadGuides` would
 * write that emptiness over a perfectly good on-disk copy. A user on a couch would watch their
 * guides disappear while the server looked healthy.
 */
export async function fetchLiveGuides(
  url: string,
  deps: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<GuideEntry[]> {
  const doFetch = deps.fetchImpl ?? fetch;
  const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS) });
  if (!res.ok) throw new Error(`loadkit guides ${res.status}`);
  const body: unknown = await res.json();
  if ((body as { degraded?: unknown })?.degraded === true) {
    throw new Error('loadkit guides: feed reported itself degraded');
  }
  const guides = (body as { guides?: unknown })?.guides;
  if (!Array.isArray(guides)) throw new Error('loadkit guides: no guides array');
  return guides.filter(isGuide);
}

/**
 * Live-then-cache guides load. Never throws.
 *
 * Unlike the catalog there is NO bundled seed — a guide is authored content that did not exist
 * when the binary was built, so the only fallback is what this install last saw. That cache is
 * on DISK rather than in memory (the catalog's is in-memory) because the failure it guards is
 * "opened the app on a couch with no wifi", which is a fresh process every time; an in-memory
 * TTL would be empty exactly when it is needed.
 *
 * `stale` says the guides on screen are the cached ones and the live fetch did not succeed, so
 * the UI can say so. A list rendering empty on a failed fetch is indistinguishable from "there
 * are no guides", and that ambiguity is what this returns a source for.
 */
export async function loadGuides(deps: {
  fetchImpl?: typeof fetch;
  url?: string;
  now?: () => number;
  readCache: () => Promise<string | null>;
  writeCache: (contents: string) => Promise<void>;
}): Promise<GuidesResult> {
  const now = deps.now ?? Date.now;
  try {
    const guides = await fetchLiveGuides(deps.url ?? DEFAULT_URL, { fetchImpl: deps.fetchImpl });
    const file: GuidesCacheFile = { version: GUIDES_CACHE_VERSION, fetchedAt: now(), guides };
    // A failed WRITE must not fail the load — the user has their guides, they just will not
    // survive a restart offline.
    await deps.writeCache(JSON.stringify(file)).catch(() => {});
    return { guides, source: 'live', fetchedAt: file.fetchedAt };
  } catch (err) {
    console.warn('[loadkit] live guides fetch failed, using cache:', err);
    const raw = await deps.readCache().catch(() => null);
    const cached = raw ? parseGuidesCache(raw) : null;
    if (!cached) return { guides: [], source: 'unavailable' };
    return { guides: cached.guides, source: 'cache', fetchedAt: cached.fetchedAt };
  }
}
