import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// gameSlug -> rigbench recipe id, as this machine last saw it in the live benchmark-targets feed.
// Kept so the "On this rig" readout can find a game's sealed bundles (filed by recipe id) when
// the feed is unreachable. Used ONLY for reading results: starting a benchmark always goes
// through the live feed, because a stale recipe would measure the wrong thing (targets.ts).

export interface RecipeIndexDeps {
  readFile: (path: string) => string;
  writeFile: (path: string, data: string) => void;
}

export const nodeRecipeIndexDeps: RecipeIndexDeps = {
  readFile: (path) => readFileSync(path, 'utf-8'),
  writeFile: (path, data) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { mode: 0o600 });
  },
};

/** Fails closed to an empty index: a missing or corrupt file means "nothing remembered". */
export function readRecipeIndex(path: string, deps: RecipeIndexDeps = nodeRecipeIndexDeps): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(deps.readFile(path));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0));
  } catch {
    return {};
  }
}

/** Best-effort: a failed write only costs the offline fallback, never the caller's operation. */
export function rememberRecipe(path: string, gameSlug: string, recipeId: string, deps: RecipeIndexDeps = nodeRecipeIndexDeps): void {
  const index = readRecipeIndex(path, deps);
  if (index[gameSlug] === recipeId) return;
  try {
    deps.writeFile(path, JSON.stringify({ ...index, [gameSlug]: recipeId }));
  } catch (err) {
    console.warn('[loadkit] could not record the benchmark recipe for offline results:', err);
  }
}
