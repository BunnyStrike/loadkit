import type { BenchmarkTarget } from '../../shared/bench-types';

// Baked into every shipped binary — installed clients keep calling it forever, so this stays on
// the brand-owned domain, not the fleet's internal one. Mirrors catalog.ts's DEFAULT_URL.
const DEFAULT_URL = process.env.LOADKIT_BENCH_TARGETS_URL ?? 'https://api.getloadkit.com/api/v1/benchmark-targets';
// Exported so tests can advance `now()` past expiry without hardcoding (and silently drifting
// from) the real TTL.
export const TTL_MS = 30 * 60 * 1000; // 30 min
const TIMEOUT_MS = 4000;

/** Fetch the live benchmark-targets feed. Throws on non-200, timeout, or a malformed body — the
 *  caller (loadBenchmarkTargets) turns any throw into []. */
export async function fetchLiveTargets(
  url: string,
  deps: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<BenchmarkTarget[]> {
  const doFetch = deps.fetchImpl ?? fetch;
  const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS) });
  if (!res.ok) throw new Error(`loadkit benchmark-targets ${res.status}`);
  const body: unknown = await res.json();
  const targets = (body as { targets?: unknown })?.targets;
  if (!Array.isArray(targets)) throw new Error('loadkit benchmark-targets: no targets array');
  return targets as BenchmarkTarget[];
}

let cache: { at: number; targets: BenchmarkTarget[] } | null = null;

/** Test-only: clear the module-level TTL cache. */
export function __resetTargetsCache(): void {
  cache = null;
}

/** Live-only benchmark-targets load, TTL-cached. Never throws.
 *
 *  Deliberately DOES NOT mirror catalog.ts's bundled-seed fallback: catalog.ts falls back to a
 *  bundled seed.json when the live fetch fails, because a stale catalog listing is still roughly
 *  correct. A stale bundled benchmark recipe is not — it would silently measure the wrong thing
 *  on a game that has since patched, which is worse than offering no benchmark at all. So on any
 *  failure this fails open to [] and caches nothing, letting the next call retry live. */
export async function loadBenchmarkTargets(
  deps: {
    fetchImpl?: typeof fetch;
    url?: string;
    now?: () => number;
  } = {},
): Promise<BenchmarkTarget[]> {
  const now = deps.now ?? Date.now;
  if (cache && now() - cache.at < TTL_MS) return cache.targets;

  const url = deps.url ?? DEFAULT_URL;
  try {
    const targets = await fetchLiveTargets(url, { fetchImpl: deps.fetchImpl });
    cache = { at: now(), targets };
    return targets;
  } catch (err) {
    console.warn('[loadkit] live benchmark-targets fetch failed, benchmarking unavailable:', err);
    return [];
  }
}

/** Match an installed Steam library entry (by appId) to its benchmark target, if any. Mirrors
 *  library-join.ts's per-store keying reasoning: a target only ever matches by steamAppId, never
 *  by coincidence on some other id, and a target with no steamAppId simply can't match yet. */
export function findTargetForAppId(targets: BenchmarkTarget[], appId: string): BenchmarkTarget | undefined {
  return targets.find((t) => t.steamAppId === appId);
}

/** Match a catalog entry (AppEntry.id / GameEntry.id, both `doc.slug` on the backend — see
 *  catalog-entry.ts's and game-entry.ts's identical `const id = trimmed(doc.slug)`) to its
 *  benchmark target by `gameSlug`, if any. This is the match the renderer's Detail screen (Task
 *  7) actually uses: Detail only ever has an AppEntry, which carries no Steam app id, and
 *  BenchmarkTarget.gameSlug exists precisely so a target can be looked up before its game even
 *  has one filled in (see that field's own comment). steamAppId-based matching
 *  (findTargetForAppId, above) is used later, inside the main process, once a target is already
 *  resolved and the run needs to read the installed Steam build id. */
export function findTargetForSlug(targets: BenchmarkTarget[], gameSlug: string): BenchmarkTarget | undefined {
  return targets.find((t) => t.gameSlug === gameSlug);
}
