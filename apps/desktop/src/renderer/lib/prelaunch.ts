import type { RecipeEntry } from '@shared/types';

/** State and policy for the pre-launch interstitial.
 *
 *  DELIBERATE DEVIATION FROM THE SPEC. §4 of
 *  docs/superpowers/specs/2026-08-26-loadkit-patches-and-mods-design.md says dismissals persist in
 *  `userData` alongside the apply journal. They persist in `localStorage` instead, because this
 *  codebase already has a precedent for exactly this class of state — RecipeView's manual-step
 *  ticks and theme.ts both keep per-user UI preference in `loadkit:`-prefixed localStorage
 *  specifically to avoid adding main-process surface for something that does not affect
 *  correctness. The journal lives in `userData` because the APPLY ENGINE runs in main and needs
 *  it; a dismissal is a renderer-only preference.
 *
 *  What the deviation costs: clearing renderer storage re-prompts once. That is the whole
 *  downside, and it is smaller than two new IPCs, a preload entry and a main-process store. */

const KEY_PREFIX = 'loadkit:prelaunch-dismissed:';

/** Guarded because localStorage can throw in a locked-down webview. Losing dismissals means one
 *  extra prompt; crashing the launch path is not acceptable. */
export function readDismissed(gameKey: string): string[] {
  try {
    const raw = window.localStorage.getItem(KEY_PREFIX + gameKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function writeDismissed(gameKey: string, recipeIds: string[]): void {
  try {
    window.localStorage.setItem(KEY_PREFIX + gameKey, JSON.stringify([...new Set(recipeIds)]));
  } catch {
    // Best-effort — see readDismissed.
  }
}

/** Add to what is already dismissed rather than replacing it, so dismissing today's prompt never
 *  silently un-dismisses something dismissed last week. */
export function dismissAll(gameKey: string, recipeIds: string[]): void {
  writeDismissed(gameKey, [...readDismissed(gameKey), ...recipeIds]);
}

/** THE POLICY, kept pure so it can be tested without a renderer, a journal or a clock.
 *
 *  A recipe prompts when it is neither APPLIED nor DISMISSED. Keying dismissals per RECIPE rather
 *  than per game is the point: a newly published recipe re-prompts once even though the user has
 *  already dismissed this game's older ones. Dismissing per game would mean the first dismissal
 *  silences every fix that game ever gets.
 *
 *  `applied` is keyed by recipe id; a missing entry means "not known to be applied", which
 *  prompts. That is the safe direction — the cost of being wrong is one dismissible screen,
 *  whereas treating unknown as applied would hide fixes silently. */
export function pendingRecipes(
  recipes: RecipeEntry[],
  applied: Record<string, boolean>,
  dismissed: string[],
): RecipeEntry[] {
  const skip = new Set(dismissed);
  return recipes.filter((r) => !skip.has(r.id) && applied[r.id] !== true);
}

/** The one line the interstitial leads with. Written here, not in JSX, so the pluralisation is
 *  testable and cannot drift between the count and the sentence. */
export function pendingSummary(gameName: string, count: number): string {
  return count === 1
    ? `${gameName} has 1 fix you haven't applied.`
    : `${gameName} has ${count} fixes you haven't applied.`;
}


/** The launch decision, extracted from App so it can be tested directly rather than through a
 *  rendered tree. Returns the recipes that should prompt — EMPTY means "just launch".
 *
 *  FAILS TOWARD LAUNCHING, everywhere. A missing IPC, a rejected status call, a throwing
 *  localStorage read: each degrades to fewer prompts, never to a blocked launch. The interstitial
 *  is a courtesy and must never be able to stop someone playing a game they own.
 *
 *  `applyStatus` is injected rather than read off `window` so a test can make it reject. */
export async function resolvePendingForLaunch(
  recipes: RecipeEntry[],
  gameKey: string,
  applyStatus: ((recipe: RecipeEntry, gameKey: string) => Promise<{ applied: boolean }>) | undefined,
): Promise<RecipeEntry[]> {
  try {
    if (!recipes || recipes.length === 0) return [];
    const dismissed = readDismissed(gameKey);

    const applied: Record<string, boolean> = {};
    if (applyStatus) {
      // Per-recipe catch, not one catch around the whole batch: one recipe whose status cannot be
      // read must not discard the answers for the others.
      const results = await Promise.all(recipes.map((r) =>
        applyStatus(r, gameKey).then((s) => [r.id, s.applied] as const).catch(() => null)));
      for (const pair of results) if (pair) applied[pair[0]] = pair[1];
    }
    return pendingRecipes(recipes, applied, dismissed);
  } catch {
    return [];
  }
}
