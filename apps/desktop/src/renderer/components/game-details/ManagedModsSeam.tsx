import type { LibraryGame } from '@shared/types';
import type { ModView } from '@shared/mods';
import type { GameModsSeam } from '../../screens/GameDetails';
import { FocusButton } from '../FocusButton';
import { gameArt } from '../../lib/gameDisplay';
import { ModLoadFailure } from '../mods/ModLoadFailure';
import { ModsTab } from './ModsTab';
import { Section, sectionFor } from './FixesTab';

/** The game Loadkit manages mods for itself (Half-Life). */
const MANAGED_MODS_GAME_KEY = 'steam:70';
/** The old catalog recipe for They Hunger; the catalog's mod replaces it, so it is hidden everywhere. */
const MANAGED_RECIPE_IDS = ['loadkit:they-hunger'];

/** What the Mods tab needs from the page around it. */
export interface ManagedModsContext {
  libraryMods: string[];
  /** Read the mods again; resolves with the new views. */
  refresh(): Promise<ModView[]>;
  /** The library changed (a mod added or removed). */
  onLibraryChanged(): void | Promise<unknown>;
  onOpenMod(modId: string): void;
  /** The mods could not be read (on a device that runs them): the tab says so, with the way to fix it, instead of vanishing. */
  failed?: boolean;
}

const modIds = (mods: ModView[]) => [...new Set(mods.map((m) => m.modId))];

/** The Mods tab for a game whose mods Loadkit installs itself: a row for every mod in the signed catalog (and any installed mod the
 *  catalog dropped), then any other `mod` recipes under "More mods". Undefined for every other game, which keeps its mod recipes in
 *  Fixes. A catalog with no mods, and no other mod recipes, leaves the tab hidden. */
export function managedModsSeam(
  entry: LibraryGame,
  mods: ModView[],
  context: ManagedModsContext = { libraryMods: [], refresh: async () => mods, onLibraryChanged() {}, onOpenMod() {} },
): GameModsSeam | undefined {
  const { installed } = entry;
  const gameKey = `${installed.store}:${installed.appId}`;
  if (gameKey !== MANAGED_MODS_GAME_KEY) return undefined;
  const others = entry.applicableRecipes.filter((r) => sectionFor(r.category) === 'mods' && !MANAGED_RECIPE_IDS.includes(r.id)).length;
  const ids = modIds(mods);
  const installedTitles = ids.flatMap((id) => {
    const here = mods.find((m) => m.modId === id && m.status === 'installed');
    return here ? [here.title] : [];
  });
  const addable = ids.length - installedTitles.length + others;
  return {
    count: ids.length + others + (context.failed ? 1 : 0),
    excludeRecipeIds: MANAGED_RECIPE_IDS,
    renderTab: ({ modRecipes, recipeCtx, status, onOpenRecipe }) => (
      <>
        {context.failed && (
          <section className="mt-5" aria-label="Mods">
            <ModLoadFailure onRetry={context.refresh} folderKey="mods-tab::steam-folder" retryKey="mods-tab::retry" />
          </section>
        )}
        {!context.failed && ids.length > 0 && <ModsTab mods={mods} libraryMods={context.libraryMods} baseArt={gameArt(entry)} onOpenMod={context.onOpenMod} refresh={context.refresh} onLibraryChanged={context.onLibraryChanged} />}
        <Section title="More mods" recipes={modRecipes} ctx={recipeCtx} onOpenRecipe={onOpenRecipe} status={status} />
      </>
    ),
    renderOverviewCard: (seeMods) => (
      <section className="rounded-sm2 border border-line bg-surface p-4">
        <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">Mods for this game</h2>
        <p className="mt-2 text-[0.9em] text-fg">
          {context.failed ? 'Mod information is unavailable right now.' : installedTitles.length > 0 ? `${installedTitles.join(', ')} installed.` : 'No mods installed yet.'}
          {!context.failed && addable > 0 ? ` ${addable} more you can add.` : ''}
        </p>
        <div className="mt-2"><FocusButton focusKey="game-details::see-mods" variant="secondary" onPress={seeMods}>See Mods</FocusButton></div>
      </section>
    ),
  };
}
