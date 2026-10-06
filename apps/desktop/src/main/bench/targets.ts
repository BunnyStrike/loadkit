import type { BenchmarkTarget } from '../../shared/bench-types';

// Baked into every shipped binary — installed clients keep calling it forever, so this stays on
// the brand-owned domain, not the fleet's internal one. Mirrors catalog.ts's DEFAULT_URL.
const DEFAULT_URL = process.env.LOADKIT_BENCH_TARGETS_URL ?? 'https://api.getloadkit.com/api/v1/benchmark-targets';
// Exported so tests can advance `now()` past expiry without hardcoding (and silently drifting
// from) the real TTL.
export const TTL_MS = 30 * 60 * 1000; // 30 min
const TIMEOUT_MS = 4000;

const SESSIONS = new Set(['game', 'desktop', 'any']);
const POLICIES = new Set(['refuse', 'warn']);

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

function optionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v : undefined;
}

/** Validate one target row from the wire feed, or drop it (final review, Important 4).
 *
 *  This function is the fix for a blind `targets as BenchmarkTarget[]` cast that let ANY JSON
 *  through under a type that promised otherwise. The concrete cost: preflight.ts's
 *  `target.appliesTo.includes(...)` threw a TypeError on an element with no `appliesTo`, straight
 *  out of the `benchmark:start` IPC handler, and the user got a generic "Something went wrong"
 *  instead of an actionable refusal. Downstream code is defended too (preflight now fails closed,
 *  service.ts guards the call), but a value that cannot possibly describe a runnable benchmark has
 *  no business reaching those layers in the first place.
 *
 *  Per-element, not per-feed — mirroring runner.ts's toValidatedArtifact deliberately: one bad row
 *  must not take out every OTHER game's perfectly good target. Optional fields (steamAppId,
 *  routeBody, minRigbenchVersion, verifiedBuild*) are carried through when present and simply
 *  omitted when not; only the fields the run genuinely cannot proceed without are required.
 *  `appliesTo` is required to be an array but MAY be empty — preflight already refuses that with
 *  its own device-class reason, which is a better message than dropping the target and claiming
 *  nothing is published. */
export function toValidatedTarget(t: unknown): BenchmarkTarget | null {
  if (!t || typeof t !== 'object') return null;
  const r = t as Record<string, unknown>;

  const id = nonEmptyString(r.id);
  const gameSlug = nonEmptyString(r.gameSlug);
  const rigbenchRecipeId = nonEmptyString(r.rigbenchRecipeId);
  const recipeBody = nonEmptyString(r.recipeBody);
  if (id === null || gameSlug === null || rigbenchRecipeId === null || recipeBody === null) return null;

  if (!Array.isArray(r.appliesTo)) return null;
  // A non-string element inside appliesTo is dropped rather than failing the whole target: it can
  // only ever fail to match a device class, never falsely match one.
  const appliesTo = r.appliesTo.filter((c): c is string => typeof c === 'string');

  const requiresSession = r.requiresSession;
  if (typeof requiresSession !== 'string' || !SESSIONS.has(requiresSession)) return null;
  const buildMismatchPolicy = r.buildMismatchPolicy;
  // Deliberately NOT defaulted: 'refuse' and 'warn' mean opposite things about whether an
  // unverified build may produce a number at all, and guessing which one an operator meant is
  // exactly the kind of silent assumption this feature refuses to make elsewhere.
  if (typeof buildMismatchPolicy !== 'string' || !POLICIES.has(buildMismatchPolicy)) return null;

  const steamAppId = optionalString(r.steamAppId);
  const routeBody = optionalString(r.routeBody);
  const minRigbenchVersion = optionalString(r.minRigbenchVersion);
  const verifiedBuildId = optionalString(r.verifiedBuildId);
  const verifiedBuildLabel = optionalString(r.verifiedBuildLabel);

  return {
    id,
    gameSlug,
    rigbenchRecipeId,
    recipeBody,
    appliesTo,
    requiresSession: requiresSession as BenchmarkTarget['requiresSession'],
    buildMismatchPolicy: buildMismatchPolicy as BenchmarkTarget['buildMismatchPolicy'],
    ...(steamAppId ? { steamAppId } : {}),
    ...(routeBody ? { routeBody } : {}),
    ...(minRigbenchVersion ? { minRigbenchVersion } : {}),
    ...(verifiedBuildId ? { verifiedBuildId } : {}),
    ...(verifiedBuildLabel ? { verifiedBuildLabel } : {}),
  };
}

/** Fetch the live benchmark-targets feed. Throws on non-200, timeout, or a malformed body — the
 *  caller (loadBenchmarkTargets) turns any throw into []. Every element is validated here, at the
 *  boundary where untrusted JSON enters (see toValidatedTarget); malformed rows are dropped, not
 *  cast into a lie. */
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
  return targets.map(toValidatedTarget).filter((t): t is BenchmarkTarget => t !== null);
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
export async function loadBenchmarkTargets(deps: TargetsLoadDeps = {}): Promise<BenchmarkTarget[]> {
  const loaded = await loadBenchmarkTargetsStatus(deps);
  return loaded.ok ? loaded.targets : [];
}

export interface TargetsLoadDeps {
  fetchImpl?: typeof fetch;
  url?: string;
  now?: () => number;
}

/** The same load, but saying whether it actually reached the feed. `[]` from
 *  loadBenchmarkTargets means either "nothing is published" or "couldn't ask"; a caller that
 *  must not confuse the two (the "On this rig" readout, which would otherwise tell an offline
 *  user their game can't be benchmarked) uses this instead. Same TTL cache, same fail-open. */
export async function loadBenchmarkTargetsStatus(
  deps: TargetsLoadDeps = {},
): Promise<{ ok: true; targets: BenchmarkTarget[] } | { ok: false }> {
  const now = deps.now ?? Date.now;
  if (cache && now() - cache.at < TTL_MS) return { ok: true, targets: cache.targets };

  const url = deps.url ?? DEFAULT_URL;
  try {
    const targets = await fetchLiveTargets(url, { fetchImpl: deps.fetchImpl });
    cache = { at: now(), targets };
    return { ok: true, targets };
  } catch (err) {
    console.warn('[loadkit] live benchmark-targets fetch failed, benchmarking unavailable:', err);
    return { ok: false };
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
