import type { LibraryGame } from '@shared/types';
import type { GameModsSeam } from '../../screens/GameDetails';
import { FocusButton } from '../FocusButton';
import { ManagedModPanel } from '../ManagedModPanel';
import { Section, sectionFor } from './FixesTab';

/** The game Loadkit manages a mod for itself (They Hunger on Half-Life). */
const MANAGED_MODS_GAME_KEY = 'steam:70';
/** The old catalog recipe for the same mod; the panel replaces it, so it is hidden everywhere. */
const MANAGED_RECIPE_IDS = ['loadkit:they-hunger'];

/** The Mods tab for a game whose mod Loadkit installs itself: the managed panel first, then any
 *  other `mod` recipes under "More mods". Undefined for every other game, which keeps its mod
 *  recipes in Fixes. */
export function managedModsSeam(entry: LibraryGame): GameModsSeam | undefined {
  const { installed } = entry;
  const gameKey = `${installed.store}:${installed.appId}`;
  if (gameKey !== MANAGED_MODS_GAME_KEY) return undefined;
  const others = entry.applicableRecipes.filter((r) => sectionFor(r.category) === 'mods' && !MANAGED_RECIPE_IDS.includes(r.id)).length;
  return {
    count: 1 + others,
    excludeRecipeIds: MANAGED_RECIPE_IDS,
    renderTab: ({ modRecipes, recipeCtx, status, onOpenRecipe }) => (
      <>
        <ManagedModPanel gameKey={gameKey} />
        <Section title="More mods" recipes={modRecipes} ctx={recipeCtx} onOpenRecipe={onOpenRecipe} status={status} />
      </>
    ),
    renderOverviewCard: (seeMods) => (
      <section className="rounded-sm2 border border-line bg-surface p-4">
        <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">Mods</h2>
        <p className="mt-2 text-[0.9em] text-fg">
          They Hunger{others > 0 ? ` and ${others} more` : ''}. Loadkit downloads and installs it for you.
        </p>
        <div className="mt-2"><FocusButton focusKey="game-details::see-mods" variant="secondary" onPress={seeMods}>See Mods</FocusButton></div>
      </section>
    ),
  };
}
