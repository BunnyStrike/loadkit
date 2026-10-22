import type { RecipeApplyStatus, RecipeEntry } from '@shared/types';

/** "Apply and play" is offered only when Loadkit can run every pending fix on its own right now.
 *  A fix that needs a person (a manual step, a refused step) would leave the promise half-kept. */
export function canApplyAll(statuses: RecipeApplyStatus[]): boolean {
  return statuses.length > 0 && statuses.every((s) => s.automatable === true);
}

/** Apply each recipe one at a time (main permits a single recipe write at once), then launch no
 *  matter what happened: the pre-launch sheet is a courtesy, never a gate. Failures are folded into
 *  one plain-language notice naming the fixes that did not apply. */
export async function applyAllThenLaunch(
  deps: {
    apply(recipe: RecipeEntry): Promise<{ ok: boolean; message?: string }>;
    launch(): Promise<void>;
  },
  recipes: RecipeEntry[],
): Promise<{ notice?: string }> {
  const failed: string[] = [];
  for (const recipe of recipes) {
    try {
      const result = await deps.apply(recipe);
      if (!result.ok) failed.push(recipe.title);
    } catch {
      failed.push(recipe.title);
    }
  }
  try { await deps.launch(); } catch { /* launching reports its own failure; never throw from here */ }
  if (failed.length === 0) return {};
  return { notice: `${failed.join(', ')} could not be applied - the game launched anyway.` };
}
