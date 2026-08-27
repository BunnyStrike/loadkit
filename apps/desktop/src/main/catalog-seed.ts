/** Regenerating the bundled offline catalog from PUBLISHED content only.
 *
 *  The bundled `seed.json` is what the app falls back to when the live catalog is unreachable.
 *  It was hand-maintained, so nothing kept it in step with the backend: it predated the publish
 *  gate and could ship apps the backend would refuse to serve, and by 2026-08-26 it had drifted
 *  the other way too (missing `prism-launcher`, which IS published). Both directions are the
 *  same defect — the bundle asserting something about the catalog that the catalog does not say.
 *
 *  Regenerating from `/api/v1/catalog` fixes it by construction: that endpoint serves published
 *  rows only, so whatever it returns is by definition servable. The refusals below exist because
 *  the failure mode of a silent bad regeneration is worse than not regenerating at all — a seed
 *  quietly emptied or filled with a degraded feed's answer ships to every user until someone
 *  notices. Pure so it is testable without a network or a filesystem. */

export interface SeedRefusal {
  ok: false;
  reason: string;
}
export interface SeedAccepted<T> {
  ok: true;
  entries: T[];
}
export type SeedDecision<T> = SeedAccepted<T> | SeedRefusal;

/** Whether a catalog payload may be written to seed.json.
 *
 *  Refuses an EMPTY catalog even though an empty catalog is a legitimate backend state: writing
 *  it would silently blank the offline experience of every installed client, and the operator
 *  running a refresh almost certainly did not mean to do that from a transient outage. If the
 *  catalog is genuinely meant to be empty, that is a deliberate act, not a build side effect. */
export function decideSeed(raw: unknown): SeedDecision<unknown> {
  const body = (raw ?? {}) as { apps?: unknown; degraded?: unknown };

  // Same signal fetchLiveCatalog honours: the feed answers 200 with an empty list when its own
  // DB is unreachable. Regenerating from that would bake an outage into the shipped binary.
  if (body.degraded === true) {
    return { ok: false, reason: 'the catalog feed reported itself degraded — refusing to bake an outage into the bundle' };
  }
  if (!Array.isArray(body.apps)) {
    return { ok: false, reason: 'catalog response has no apps array' };
  }
  if (body.apps.length === 0) {
    return { ok: false, reason: 'catalog returned zero apps — refusing to blank the bundled offline list' };
  }
  for (const app of body.apps) {
    const id = (app as { id?: unknown })?.id;
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, reason: 'catalog contains an entry with no id' };
    }
  }
  return { ok: true, entries: body.apps };
}

/** What changed, for the operator running the refresh. A seed regeneration that silently drops
 *  half the catalog should be visible at the moment it happens, not discovered on a device. */
export function seedDiff(before: unknown[], after: unknown[]): { added: string[]; removed: string[] } {
  const ids = (xs: unknown[]) => new Set(xs.map((x) => String((x as { id?: unknown })?.id ?? '')));
  const b = ids(before);
  const a = ids(after);
  return {
    added: [...a].filter((id) => !b.has(id)).sort(),
    removed: [...b].filter((id) => !a.has(id)).sort(),
  };
}
