import type { ApplyRecipeResult, RecipeApplyRequest, RecipeApplyStatus, RecipeEntry } from '@shared/types';
import { isAutomaticRecipe } from '@shared/recipe-automation';

/** State and policy for the pre-launch interstitial.
 *
 *  DELIBERATE DEVIATION FROM THE SPEC. §4 of
 *  the loadkit patches and mods design notes says dismissals persist in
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
const AUTO_KEY_PREFIX = 'loadkit:auto-apply:';
const SUPPRESSED_KEY_PREFIX = 'loadkit:auto-apply-suppressed:';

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

export function readAutoApply(gameKey: string): boolean {
  try { return window.localStorage.getItem(AUTO_KEY_PREFIX + gameKey) !== 'off'; }
  catch { return true; }
}

function readSuppressed(gameKey: string): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(SUPPRESSED_KEY_PREFIX + gameKey) ?? '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch { return []; }
}

export function setAutoApply(gameKey: string, enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_KEY_PREFIX + gameKey, enabled ? 'on' : 'off');
    // Re-enabling is the explicit recovery path after Revert suppresses one recipe.
    if (enabled) window.localStorage.removeItem(SUPPRESSED_KEY_PREFIX + gameKey);
  } catch { /* preference storage is best-effort */ }
}

export function suppressAutoApply(gameKey: string, recipeId: string): void {
  try {
    window.localStorage.setItem(SUPPRESSED_KEY_PREFIX + gameKey,
      JSON.stringify([...new Set([...readSuppressed(gameKey), recipeId])]));
  } catch { /* preference storage is best-effort */ }
}

/** Deliberately narrower than the display vocabulary, and shared with main so both judge a
 *  recipe the same way: a launch option, in-game setting or XML config edit still needs a person
 *  today, so calling it automatic would hide unfinished work. */
export { isAutomaticRecipe };

/** What is left of this recipe waits for a person: it has no trust level, and no person's earlier apply to lean on. */
export function needsPress(recipe: RecipeEntry, status: Pick<RecipeApplyStatus, 'canRevert' | 'startedAutomatically'>): boolean {
  return recipe.trust === 'unverified' || (recipe.automaticApply === false && (!status.canRevert || status.startedAutomatically === true));
}

export interface PrepareLaunchDeps {
  gameKey: string;
  installDir: string;
  status(input: RecipeApplyRequest): Promise<RecipeApplyStatus>;
  apply(input: RecipeApplyRequest): Promise<ApplyRecipeResult>;
}

/** Apply file-only, standard-risk recipes before launch. Status and apply run sequentially because
 * the main process intentionally permits only one recipe write at a time. Every error is returned
 * as a notice and omitted from the interstitial so a repair can never prevent the game launching. */
export async function prepareRecipesForLaunch(
  recipes: RecipeEntry[],
  deps: PrepareLaunchDeps,
): Promise<{ pending: RecipeEntry[]; failures: { recipeId: string; reason: string }[] }> {
  const pending: RecipeEntry[] = [];
  const failures: { recipeId: string; reason: string }[] = [];
  const dismissed = new Set(readDismissed(deps.gameKey));
  const suppressed = new Set(readSuppressed(deps.gameKey));
  const automaticOn = readAutoApply(deps.gameKey);

  for (const recipe of recipes) {
    // A tester's unverified recipe is used from its own page only: it never applies here and never asks.
    if (recipe.trust === 'unverified') continue;
    const input = { recipe, gameKey: deps.gameKey, installDir: deps.installDir };
    // A catalog recipe (automaticApply:false) the user already applied is judged by main's status:
    // `finishing` means unchanged steps, so completing its waiting steps needs no new approval.
    const automaticShape = isAutomaticRecipe(recipe);
    // Could this recipe finish by itself if main reports it `finishing`? Same shape test minus the
    // catalog's automaticApply:false, which main only waives for an unchanged, already-applied recipe.
    const finishShape = isAutomaticRecipe(recipe, { finishingApplied: true });
    // Dismissed, and unable to auto-apply: every branch below skips it, so don't make Play wait.
    if (dismissed.has(recipe.id) && (!finishShape || !automaticOn || suppressed.has(recipe.id))) continue;
    let status: RecipeApplyStatus;
    try { status = await deps.status(input); }
    catch {
      // A missing read must never trigger a write. Surface the recipe for review unless the user
      // disabled or explicitly suppressed automatic fixes for it.
      if (!dismissed.has(recipe.id) && (!automaticShape ||
        (automaticOn && !suppressed.has(recipe.id)))) pending.push(recipe);
      continue;
    }
    // Everything that can be done is done; the rest waits for the game to create its settings on a
    // first launch. Not a failure and not a prompt: it is planned again next launch.
    if (status.installState === 'waiting-first-launch') continue;
    // The catalog shape is necessary but not sufficient: only main can see that, say, an existing
    // JSON config does not parse, which leaves that edit to a person. `finishing` is main saying the
    // user already applied this exact recipe and its remaining steps are now plannable; that is the
    // only way a catalog recipe (automaticApply:false) applies without a click. A changed recipe is
    // never `finishing` (steps hash), and a non-standard risk class never has the finish shape.
    const finishing = finishShape && status.installState === 'finishing' && status.resumable === true;
    // Without a level, only a person's own earlier apply stands in for the click.
    const automatic = (automaticShape || (finishing && !status.startedAutomatically)) && status.automatable === true;
    if (automatic) {
      if (status.installState === 'installed') continue;
      if (!automaticOn || suppressed.has(recipe.id)) continue;
      // Dismissed means "not this one", also when a trust level arrives later. Finishing is not a new fix.
      if (dismissed.has(recipe.id) && !finishing) continue;
      // Partial is a prompt, except a recipe Loadkit already applied whose waiting step is now ready.
      if (status.installState !== 'not-installed' && !finishing) {
        if (!dismissed.has(recipe.id)) pending.push(recipe);
        continue;
      }
      try {
        const result = await deps.apply({ ...input, automatic: true });
        if (!result.ok) {
          console.warn('[loadkit] automatic recipe apply failed', { gameKey: deps.gameKey, recipeId: recipe.id, reason: result.reason });
          failures.push({ recipeId: recipe.id, reason: result.reason });
        }
      } catch {
        console.warn('[loadkit] automatic recipe apply failed', { gameKey: deps.gameKey, recipeId: recipe.id });
        failures.push({ recipeId: recipe.id, reason: 'The fix could not be applied.' });
      }
      continue;
    }
    // A recipe that needs a person prompts only while it is not known to be done: installed on
    // disk, or applied by Loadkit per the journal (`canRevert`) with its files read and still in
    // place. The journal covers what the disk cannot show: a step left to a person keeps a mixed
    // recipe at partial even when it is finished. The old launch path skipped applied recipes too;
    // without this a fix the user already applied asks "a fix you haven't applied" forever.
    // Files removed since (Steam Verify) prompt again, and so does `unknown`: the disk was never
    // read (a game update that changed the executable also tends to reset the patched files).
    // `finishing` that could not finish by itself (not automatable) is not "done": it prompts.
    const done = status.installState === 'installed'
      || (status.canRevert === true && !status.removedSinceApplied && status.installState !== 'unknown' && status.installState !== 'finishing');
    if (!done && !dismissed.has(recipe.id)) pending.push(recipe);
  }
  return { pending, failures };
}

export async function runLaunchPolicy<T extends { ok: boolean }>(
  recipes: RecipeEntry[],
  deps: PrepareLaunchDeps,
  launch: () => Promise<T>,
): Promise<
  | { kind: 'prompt'; pending: RecipeEntry[]; failures: { recipeId: string; reason: string }[] }
  | { kind: 'launched'; launch: T; failures: { recipeId: string; reason: string }[] }
> {
  const prepared = await prepareRecipesForLaunch(recipes, deps);
  if (prepared.pending.length > 0) return { kind: 'prompt', ...prepared };
  return { kind: 'launched', launch: await launch(), failures: prepared.failures };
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
