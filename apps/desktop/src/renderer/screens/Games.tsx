import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { LibraryGame, RecipeEntry } from '@shared/types';
import { CoverArt } from '../components/CoverArt';
import { FocusProvider } from '../lib/FocusProvider';

const GRID_FOCUS_KEY = 'games-grid';

// `Grid` / `FocusableTile` (used by Library) are typed directly to `AppEntry` — they render an
// app catalog entry, not a Steam install joined to a recipe catalog row. Rather than force a
// `LibraryGame` through that shape (or loosen those components' types for one caller), this tile
// is built by hand, deliberately mirroring FocusableTile's structure, classes, and focus wiring
// (`focus-ring`, `is-focused`, the same CoverArt + gradient + label layout) so it looks and
// navigates identically. CoverArt itself IS reused directly — it was already generic.
// One choice in the expanded picker (more than one applicable recipe). A separate focusable
// leaf, not a click handler on a shared list — reachable by gamepad the same way every other
// focusable control on this screen is, not just by mouse.
function RecipeChoice({
  gameId, recipe, onOpenRecipe, autoFocus,
}: { gameId: string; recipe: RecipeEntry; onOpenRecipe: (recipe: RecipeEntry) => void; autoFocus: boolean }) {
  const open = () => onOpenRecipe(recipe);
  const { ref, focusKey, focused } = useFocusable({
    focusKey: `${gameId}::recipe-choice::${recipe.id}`,
    onEnterPress: open,
  });
  // The tile's own button (which held focus) unmounts the instant the list of choices
  // replaces it, so focus has to be explicitly re-targeted onto the first choice — otherwise
  // it silently falls off the focus tree and every D-pad/Enter press no-ops.
  useEffect(() => { if (autoFocus) setFocus(focusKey); }, [autoFocus, focusKey]);
  return (
    <button ref={ref} data-focusable="true" onClick={open}
      className={`focus-ring block w-full truncate rounded-sm2 border border-line-strong bg-surface-2
        px-2.5 py-1.5 text-left text-[0.78em] font-medium text-fg transition-colors hover:bg-surface
        ${focused ? 'is-focused' : ''}`}>
      {recipe.title}
    </button>
  );
}

function GameTile({ entry, onOpenRecipe }: { entry: LibraryGame; onOpenRecipe: (recipe: RecipeEntry) => void }) {
  const recipes = entry.applicableRecipes;
  const count = recipes.length;
  const [picking, setPicking] = useState(false);
  // Implementation-plan behavior: exactly one applicable recipe opens it directly (unchanged);
  // more than one expands the tile into a list of choices instead of guessing which the user
  // meant by always opening applicableRecipes[0] — that silently stranded every recipe past
  // the first, even though the tile's own count promised more than one existed.
  const activate = () => {
    if (count === 0) return;
    if (count === 1) { onOpenRecipe(recipes[0]); return; }
    setPicking(true);
  };
  const { ref, focused } = useFocusable({ onEnterPress: activate });

  if (picking) {
    return (
      <div style={{ width: 'var(--tile)' }}
        className="overflow-hidden rounded-tile border border-line-strong bg-surface p-2.5">
        <div className="truncate font-display text-[0.82em] font-semibold leading-tight text-fg">
          {entry.installed.name}
        </div>
        <ul className="mt-2 space-y-1.5">
          {recipes.map((recipe, i) => (
            <li key={recipe.id}>
              <RecipeChoice gameId={entry.installed.appId} recipe={recipe} onOpenRecipe={onOpenRecipe} autoFocus={i === 0} />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <button ref={ref} data-focusable="true" onClick={activate}
      className={`focus-ring group block overflow-hidden rounded-tile border border-line bg-surface text-left
        transition hover:border-line-strong hover:shadow-[0_14px_34px_-18px_rgba(0,0,0,0.85)] ${focused ? 'is-focused' : ''}`}
      style={{ width: 'var(--tile)' }}>
      <div className="relative transition duration-200 group-hover:brightness-[1.08]">
        <CoverArt name={entry.installed.name} src={entry.game?.art['cover-2:3']} className="aspect-[2/3] w-full" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3
          bg-gradient-to-t from-[rgba(8,9,12,0.94)] via-[rgba(8,9,12,0.35)] to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-2.5">
          <div className="truncate font-display text-[0.92em] font-semibold leading-tight text-fg">
            {entry.installed.name}
          </div>
          {/* A game with zero applicable recipes stays in the list — never hide a game the
              user can see in their own Steam library — but says honestly that Loadkit has
              nothing for it yet, at the same visual weight as a fix count. */}
          <div className="truncate text-[0.72em] text-muted">
            {count > 0 ? `${count} ${count === 1 ? 'fix' : 'fixes'} available` : 'Nothing known for this device yet'}
          </div>
        </div>
      </div>
    </button>
  );
}

function GamesGrid({ games, onOpenRecipe }: { games: LibraryGame[]; onOpenRecipe: (recipe: RecipeEntry) => void }) {
  const { ref, focusKey } = useFocusable({
    focusKey: GRID_FOCUS_KEY, trackChildren: true, saveLastFocusedChild: true,
  });
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="grid gap-[var(--gap)]"
        style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
        {games.map((entry, i) => (
          <div key={entry.installed.appId} className="tile-in"
            style={{ '--stagger': `${Math.min(i, 22) * 26}ms` } as CSSProperties}>
            <GameTile entry={entry} onOpenRecipe={onOpenRecipe} />
          </div>
        ))}
      </div>
    </FocusProvider>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring mt-8 rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Back
    </button>
  );
}

export function Games({
  onOpenRecipe,
  onBack,
}: {
  onOpenRecipe: (recipe: RecipeEntry) => void;
  onBack: () => void;
}) {
  const [games, setGames] = useState<LibraryGame[] | null>(null);

  useEffect(() => {
    let live = true;
    window.loadkit
      .getGameLibrary()
      .then((g) => { if (live) setGames(g); })
      // Never blocks the screen: a failed scan renders the empty state, not an error dialog.
      .catch(() => { if (live) setGames([]); });
    return () => { live = false; };
  }, []);

  const { ref, focusKey } = useFocusable({
    focusKey: 'games-root', trackChildren: true, saveLastFocusedChild: true,
  });

  // Unconditional root focus on mount, matching every other screen (Detail.tsx:40-43,
  // Settings.tsx:70-73) — without this, Back is reachable only by navigating down from TopBar.
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  // Once the scan resolves, refine focus: if there's at least one game, delegate straight to
  // the grid's first tile (mirrors Library's auto-focus-on-load). If there are none — including
  // a failed scan, which resolves to [] — re-target the root so it lands on whatever IS
  // focusable (the Back button), instead of leaving focus on a container with nothing in it.
  const didAutoFocusRef = useRef(false);
  useEffect(() => {
    if (games !== null && !didAutoFocusRef.current) {
      didAutoFocusRef.current = true;
      setFocus(games.length > 0 ? GRID_FOCUS_KEY : focusKey);
    }
  }, [games, focusKey]);

  if (games === null) {
    return (
      <FocusProvider value={focusKey}>
        <div ref={ref} className="app-shell screen-in px-shell pt-7 text-muted">Scanning your library…</div>
      </FocusProvider>
    );
  }

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell screen-in px-shell pt-7">
        <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Games</h1>
        {games.length > 0 && (
          <p className="mt-2 text-[0.85em] text-muted">
            {games.length} installed {games.length === 1 ? 'game' : 'games'}
          </p>
        )}

        {games.length === 0 ? (
          <div className="mt-8 rounded-tile border border-line bg-surface/40 px-6 py-14 text-center">
            <p className="font-display text-[1.05em] text-fg">No installed games found.</p>
            <p className="mt-1 text-[0.85em] text-muted">
              Loadkit reads Steam&apos;s library manifests on this device — if Steam is installed
              elsewhere, nothing will show here yet.
            </p>
          </div>
        ) : (
          <div className="mt-8">
            <GamesGrid games={games} onOpenRecipe={onOpenRecipe} />
          </div>
        )}

        <BackButton onPress={onBack} />
      </div>
    </FocusProvider>
  );
}
