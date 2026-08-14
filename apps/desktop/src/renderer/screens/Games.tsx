import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { InstalledGame, LibraryGame, RecipeEntry } from '@shared/types';
import { CoverArt } from '../components/CoverArt';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import { FocusProvider } from '../lib/FocusProvider';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';

const GRID_FOCUS_KEY = 'games-grid';
const BACK_FOCUS_KEY = 'games-back';
const ADD_GAME_FOCUS_KEY = 'games-add';

// The renderer has no node:path (no Node integration — see electron.vite.config.ts, no
// `require('path')`/`from 'node:path'` anywhere under src/renderer), and the exec path came
// from the native dialog (main process) as a plain string, so the "prefill with the file's
// basename" step in the brief is done by hand here. Splits on BOTH separators since the picked
// path can be either a Windows or POSIX path depending on the host OS.
function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

// appIds are only unique WITHIN a store — Steam and Epic each mint their own, so once the
// library merges both (Task 1/3), a Steam appId and an Epic appId can collide. Every place that
// needs a stable per-game identity (React `key`, Norigin `focusKey`, test ids) uses this instead
// of `installed.appId` alone.
function compositeId(installed: InstalledGame): string {
  return `${installed.store}:${installed.appId}`;
}

const STORE_LABEL: Record<InstalledGame['store'], string> = { steam: 'Steam', epic: 'Epic', gog: 'GOG', manual: 'Added' };

// `Grid` / `FocusableTile` (used by Library) are typed directly to `AppEntry` — they render an
// app catalog entry, not a Steam install joined to a recipe catalog row. Rather than force a
// `LibraryGame` through that shape (or loosen those components' types for one caller), this tile
// is built by hand, deliberately mirroring FocusableTile's structure, classes, and focus wiring
// (`focus-ring`, `is-focused`, the same CoverArt + gradient + label layout) so it looks and
// navigates identically. CoverArt itself IS reused directly — it was already generic; so is the
// `useFocusScroll` hook — GameTile wires it into `onFocus` the same way FocusableTile does, so
// this grid centers the focused row inside `<main data-scroll-viewport>` too.
// One choice in the expanded picker (more than one applicable recipe). A separate focusable
// leaf, not a click handler on a shared list — reachable by gamepad the same way every other
// focusable control on this screen is, not just by mouse.
function RecipeChoice({
  gameId, recipe, ctx, onOpenRecipe, autoFocus,
}: {
  gameId: string; recipe: RecipeEntry; ctx: { installDir: string; gameKey: string };
  onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => void; autoFocus: boolean;
}) {
  const open = () => onOpenRecipe(recipe, ctx);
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

function GameTile({ entry, onOpenRecipe, onLibraryChange }: {
  entry: LibraryGame; onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => void;
  onLibraryChange: () => void;
}) {
  const recipes = entry.applicableRecipes;
  const count = recipes.length;
  const id = compositeId(entry.installed);
  const isManual = entry.installed.store === 'manual';
  const [picking, setPicking] = useState(false);
  // The apply engine (RecipeView) needs to know WHERE to apply a fix (installDir) and WHICH
  // game's journal entry it belongs to (gameKey) — neither is on RecipeEntry itself, so both
  // travel alongside it from here, the one place that actually has the InstalledGame. `gameKey`
  // is deliberately the same `store:appId` composite as `id` above (compositeId), not a new
  // format — the apply-engine journal doesn't need a third identity scheme.
  const ctx = { installDir: entry.installed.installDir, gameKey: id };
  // Implementation-plan behavior: exactly one applicable recipe opens it directly (unchanged);
  // more than one expands the tile into a list of choices instead of guessing which the user
  // meant by always opening applicableRecipes[0] — that silently stranded every recipe past
  // the first, even though the tile's own count promised more than one existed. This used to be
  // the tile's PRIMARY action; now that Enter/click launches the game (below), it's the
  // secondary "Details" affordance's job — same behavior, reached a different way.
  const openDetails = () => {
    if (count === 0) return;
    if (count === 1) { onOpenRecipe(recipes[0], ctx); return; }
    setPicking(true);
  };

  // Primary activation: launch, mirroring FeaturedHero's onPrimaryPress (screens/Games.tsx was
  // recipe-only before Task 3 wired a real launcher). `window.loadkit.launchGame` never throws
  // (see LoadkitApi.launchGame's contract) — it resolves `{ok:false, reason}` on an unsupported
  // store or a failed shell.openExternal — but the `.catch` is kept anyway as a last-resort guard
  // so a launch attempt can never crash the tile. A failed/unsupported launch degrades quietly: a
  // small inline hint, not a dialog or a thrown error.
  const [launchHint, setLaunchHint] = useState<string | null>(null);
  const launch = () => {
    setLaunchHint(null);
    if (!window.loadkit?.launchGame) return;
    window.loadkit.launchGame(entry.installed)
      .then((result) => { if (!result.ok) setLaunchHint("Couldn't launch"); })
      .catch(() => setLaunchHint("Couldn't launch"));
  };

  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey } = useFocusable({ onEnterPress: launch, onFocus: centerOnFocus });
  const { ref: detailsRef, focused: detailsFocused, focusKey: detailsFocusKey } = useFocusable({ onEnterPress: openDetails });
  const onHoverFocus = useHoverFocus(focusKey);
  const onDetailsHoverFocus = useHoverFocus(detailsFocusKey);

  // Remove is only offered for a manually-added entry — a Steam/Epic/GOG row is owned by that
  // store, not by manual-games-store.ts, so `removeManualGame` would silently no-op on its id
  // (a different id space entirely). Fail-soft like `launch` above: a rejected/failed removal
  // leaves the tile exactly as it was rather than throwing through the focus-navigation tree.
  const [removeHint, setRemoveHint] = useState<string | null>(null);
  const remove = () => {
    setRemoveHint(null);
    if (!window.loadkit?.removeManualGame) return;
    window.loadkit.removeManualGame(entry.installed.appId)
      .then(onLibraryChange)
      .catch(() => setRemoveHint("Couldn't remove"));
  };
  const { ref: removeRef, focused: removeFocused, focusKey: removeFocusKey } = useFocusable({ onEnterPress: remove });
  const onRemoveHoverFocus = useHoverFocus(removeFocusKey);

  // Right-click context menu (mouse-only affordance — see ContextMenu.tsx's header comment on
  // why it's deliberately not a Norigin focusable). Reuses the exact same launch/openDetails/
  // remove handlers the tile's own buttons already call; no new launch/remove logic lives here.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuItems: ContextMenuItem[] = [
    { label: 'Launch', onSelect: launch },
    { label: count > 0 ? 'Fixes' : 'Details', onSelect: openDetails },
  ];
  if (isManual) menuItems.push({ label: 'Remove', danger: true, onSelect: remove });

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
              <RecipeChoice gameId={id} recipe={recipe} ctx={ctx} onOpenRecipe={onOpenRecipe} autoFocus={i === 0} />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className="relative" style={{ width: 'var(--tile)' }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
      <button ref={ref} data-focusable="true" onClick={launch} onMouseEnter={onHoverFocus}
        className={`focus-ring group block w-full overflow-hidden rounded-tile border border-line bg-surface text-left
          transition hover:border-line-strong hover:shadow-[0_14px_34px_-18px_rgba(0,0,0,0.85)] ${focused ? 'is-focused' : ''}`}>
        <div className="relative transition duration-200 group-hover:brightness-[1.08]">
          <CoverArt name={entry.installed.name} art={entry.game?.art ?? {}} kind="cover-2:3" className="aspect-[2/3] w-full" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3
            bg-gradient-to-t from-[rgba(8,9,12,0.94)] via-[rgba(8,9,12,0.35)] to-transparent" />
          {/* Per-tile source badge — same top-left "badge slot" FocusableTile uses for its
              category chip, but token-styled (bg-surface/text-muted/border-line) rather than
              FocusableTile's hardcoded rgba/white — this one has to read correctly across all
              five themes, not just the one dark palette FocusableTile's chip was built against. */}
          <span data-testid={`game-badge-${id}`}
            className="absolute left-2 top-2 rounded-full border border-line bg-surface/90 px-2 py-0.5
              text-[0.6em] font-medium uppercase tracking-wider text-muted backdrop-blur-xs">
            {STORE_LABEL[entry.installed.store]}
          </span>
          <div className="absolute inset-x-0 bottom-0 p-2.5">
            <div className="truncate font-display text-[0.92em] font-semibold leading-tight text-fg">
              {entry.installed.name}
            </div>
            {/* A game with zero applicable recipes stays in the list — never hide a game the
                user can see in their own library — but says honestly that Loadkit has
                nothing for it yet, at the same visual weight as a fix count. */}
            <div className="truncate text-[0.72em] text-muted">
              {count > 0 ? `${count} ${count === 1 ? 'fix' : 'fixes'} available` : 'Nothing known for this device yet'}
            </div>
            {launchHint && <div className="truncate text-[0.68em] text-muted">{launchHint}</div>}
            {removeHint && <div className="truncate text-[0.68em] text-muted">{removeHint}</div>}
          </div>
        </div>
      </button>
      {/* Manual-only, same corner-overlay technique as Details (a sibling focusable, not nested
          inside the primary <button>). Non-manual tiles render nothing here — this must not
          change anything about a Steam/Epic/GOG tile. */}
      {isManual && (
        <button ref={removeRef} data-focusable="true" onClick={remove} onMouseEnter={onRemoveHoverFocus} data-testid={`game-remove-${id}`}
          className={`focus-ring absolute bottom-2 right-2 z-10 rounded-full border border-line-strong bg-surface/90
            px-2.5 py-1 text-[0.62em] font-semibold uppercase tracking-wider text-fg backdrop-blur-xs transition-colors
            hover:bg-surface-2 ${removeFocused ? 'is-focused' : ''}`}>
          Remove
        </button>
      )}
      {/* Secondary action, mirroring FeaturedHero's Play/Details pair: a real, always-reachable
          Norigin focusable rendered as a SIBLING of the primary button (not nested inside it —
          a <button> inside a <button> is invalid HTML and breaks click targeting) and positioned
          on top of it via absolute placement, the same corner-overlay trick FocusableTile uses
          for its favorite-star badge. Opens the exact same recipe/detail path the whole tile used
          to open before this task — nothing about that path changed, only how it's reached. */}
      <button ref={detailsRef} data-focusable="true" onClick={openDetails} onMouseEnter={onDetailsHoverFocus} data-testid={`game-details-${id}`}
        className={`focus-ring absolute right-2 top-2 z-10 rounded-full border border-line-strong bg-surface/90
          px-2.5 py-1 text-[0.62em] font-semibold uppercase tracking-wider text-fg backdrop-blur-xs transition-colors
          hover:bg-surface-2 ${detailsFocused ? 'is-focused' : ''}`}>
        Details
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  );
}

function GamesGrid({ games, onOpenRecipe, onLibraryChange }: {
  games: LibraryGame[]; onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => void;
  onLibraryChange: () => void;
}) {
  const { ref, focusKey } = useFocusable({
    focusKey: GRID_FOCUS_KEY, trackChildren: true, saveLastFocusedChild: true,
  });
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="grid gap-[var(--gap)]"
        style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
        {games.map((entry, i) => (
          // Composite `store:appId` — appIds are only unique WITHIN a store, and the library now
          // merges Steam + Epic (Task 1/3), so two entries can otherwise collide on this key.
          <div key={compositeId(entry.installed)} className="tile-in"
            style={{ '--stagger': `${Math.min(i, 22) * 26}ms` } as CSSProperties}>
            <GameTile entry={entry} onOpenRecipe={onOpenRecipe} onLibraryChange={onLibraryChange} />
          </div>
        ))}
      </div>
    </FocusProvider>
  );
}

const ADD_NAME_FOCUS_KEY = 'games-add-name';
const ADD_CONFIRM_FOCUS_KEY = 'games-add-confirm';
const ADD_CANCEL_FOCUS_KEY = 'games-add-cancel';

// Mirrors BackButton's useFocusable+focus-ring+onClick pattern exactly — the same real Norigin
// focusable, just with an async onEnterPress: the native dialog (window.loadkit.pickGameExecutable)
// is the ONLY source of an exec path (see LoadkitApi.pickGameExecutable's contract), and a
// canceled dialog resolves null, which is a deliberate no-op — it must NOT call addManualGame.
function AddGameButton({ onPress, focusKey }: { onPress: () => void; focusKey?: string }) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
  return (
    <button ref={ref} data-focusable="true" onClick={onPress} data-testid="games-add-button"
      className={`focus-ring shrink-0 rounded-sm2 border border-line-strong bg-surface px-4 py-2 font-display
        text-[0.78em] font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2
        ${focused ? 'is-focused' : ''}`}>
      Add a game
    </button>
  );
}

// The inline "name this game" step between picking an executable and persisting it. Rendered
// only once an exec path has been chosen (Games root gates this on `addingExec !== null`).
// Prefilled with the file's basename by the caller; the confirm/cancel controls are real
// focusables (SearchField already established that a Norigin `ref` attaches directly to an
// `<input>`, not just buttons) so the whole row stays controller/keyboard reachable — no modal
// pattern exists elsewhere in this repo to reuse, so this is a plain inline row per the brief.
function AddGameRow({
  exec, name, onNameChange, onConfirm, onCancel, error,
}: {
  exec: string; name: string; onNameChange: (v: string) => void; onConfirm: () => void; onCancel: () => void; error: string | null;
}) {
  const { ref: nameRef, focused: nameFocused } = useFocusable({ focusKey: ADD_NAME_FOCUS_KEY });
  const { ref: confirmRef, focused: confirmFocused } = useFocusable({ focusKey: ADD_CONFIRM_FOCUS_KEY, onEnterPress: onConfirm });
  const { ref: cancelRef, focused: cancelFocused } = useFocusable({ focusKey: ADD_CANCEL_FOCUS_KEY, onEnterPress: onCancel });

  // Move focus onto the name field the instant this row mounts (i.e. the instant a pick
  // resolves) — otherwise focus is left stranded on the now-unmounted Add button, exactly the
  // stranded-focus trap RecipeChoice's own autoFocus effect (above) documents and fixes.
  useEffect(() => { setFocus(ADD_NAME_FOCUS_KEY); }, []);

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 rounded-sm2 border border-line-strong bg-surface/60 p-3">
      <span className="min-w-0 max-w-64 truncate text-[0.78em] text-muted" title={exec}>{exec}</span>
      <input ref={nameRef} data-testid="games-add-name-input"
        className={`focus-ring w-56 rounded-sm2 border border-line bg-surface-2 px-2.5 py-1.5 text-[0.8em] text-fg
          outline-hidden placeholder:text-muted-2 ${nameFocused ? 'is-focused' : ''}`}
        placeholder="Name" value={name} onChange={(e) => onNameChange(e.target.value)}
        // Enter submits, same as clicking Add — a text input doesn't go through Norigin's
        // onEnterPress (that fires on D-pad/gamepad confirm, not on a native keydown while a
        // real DOM element holds focus), so without this a keyboard/controller user typing here
        // has to tab away to "Add" just to confirm. Escape is deliberately left alone — this
        // screen already has a global back handler and a second, competing Escape here would be
        // ambiguous (cancel the row vs. leave the screen).
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onConfirm(); } }} />
      <button ref={confirmRef} data-focusable="true" onClick={onConfirm} data-testid="games-add-confirm"
        className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-3 py-1.5 text-[0.78em]
          font-semibold text-fg transition-colors hover:bg-surface-2 ${confirmFocused ? 'is-focused' : ''}`}>
        Add
      </button>
      <button ref={cancelRef} data-focusable="true" onClick={onCancel} data-testid="games-add-cancel"
        className={`focus-ring rounded-sm2 border border-line bg-surface px-3 py-1.5 text-[0.78em] font-medium
          text-muted transition-colors hover:bg-surface-2 ${cancelFocused ? 'is-focused' : ''}`}>
        Cancel
      </button>
      {error && <div className="w-full text-[0.72em] text-muted">{error}</div>}
    </div>
  );
}

function BackButton({ onPress, focusKey }: { onPress: () => void; focusKey?: string }) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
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
  onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => void;
  onBack: () => void;
}) {
  const [games, setGames] = useState<LibraryGame[] | null>(null);

  // Lifted out of the mount-only effect it used to be (Task 4) so add/remove can re-run it —
  // without this, a freshly added or removed manual game only shows up after a restart. The
  // `live` unmount-guard from the original effect becomes a ref here, since this function now
  // outlives any single effect invocation and is called imperatively, not just once on mount.
  const liveRef = useRef(true);
  useEffect(() => () => { liveRef.current = false; }, []);
  const loadLibrary = useCallback(() => {
    window.loadkit
      .getGameLibrary()
      .then((g) => { if (liveRef.current) setGames(g); })
      // Never blocks the screen: a failed scan renders the empty state, not an error dialog.
      .catch(() => { if (liveRef.current) setGames([]); });
  }, []);

  useEffect(() => { loadLibrary(); }, [loadLibrary]);

  // Add-a-game flow state (Task 4): `addingExec` gates the inline AddGameRow — null means
  // closed. Kept separate from `addName` deliberately (rather than one `{exec,name} | null`
  // object) so AddGameRow's mount-focus effect can depend on `addingExec` alone; it only changes
  // when the row opens/closes, never on every keystroke the way a combined object would.
  const [addingExec, setAddingExec] = useState<string | null>(null);
  const [addName, setAddName] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const startAdd = () => {
    if (!window.loadkit?.pickGameExecutable) return;
    window.loadkit.pickGameExecutable().then((exec) => {
      // A canceled dialog resolves null — deliberate no-op, addManualGame must not be called.
      if (!exec) return;
      setAddingExec(exec);
      setAddName(basenameOf(exec));
      setAddError(null);
    });
  };

  const confirmAdd = () => {
    if (!addingExec) return;
    const exec = addingExec;
    // Blank/whitespace-only name falls back to the backend's own basename derivation
    // (buildManualGame) rather than persisting a whitespace name — the backend's own
    // `input.name.length > 0` check would otherwise accept a string of pure spaces verbatim.
    const trimmed = addName.trim();
    window.loadkit.addManualGame({ exec, name: trimmed.length > 0 ? trimmed : undefined })
      .then((result) => {
        if (!result.ok) { setAddError("Couldn't add that game"); return; }
        setAddingExec(null);
        setAddName('');
        setAddError(null);
        loadLibrary();
        // AddGameRow's name-field focusable is about to unmount; without this, Norigin's
        // auto-restore sends focus to the nearest surviving ancestor (`games-root`), which then
        // falls through to ITS default child — landing on the grid instead of back on the button
        // that opened this flow. Explicit beats implicit here, same reasoning as every other
        // setFocus call on this screen.
        setFocus(ADD_GAME_FOCUS_KEY);
      })
      .catch(() => setAddError("Couldn't add that game"));
  };

  const cancelAdd = () => {
    setAddingExec(null);
    setAddName('');
    setAddError(null);
    // Same auto-restore gap as the confirm path above — Cancel closes the row too.
    setFocus(ADD_GAME_FOCUS_KEY);
  };

  const { ref, focusKey } = useFocusable({
    focusKey: 'games-root', trackChildren: true, saveLastFocusedChild: true,
  });

  // Unconditional root focus on mount, matching every other screen (Detail.tsx:40-43,
  // Settings.tsx:70-73) — without this, Back is reachable only by navigating down from TopBar.
  // The root IS the right target here (unlike the two effects below): during the scan, the only
  // thing rendered is a plain "Scanning your library…" string — the Back button below isn't
  // mounted yet, so there's nothing else to delegate to. This is a brief, transient window; the
  // refinement effect below re-targets focus onto a real element the moment the scan resolves.
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  // Once the scan resolves, refine focus onto a real leaf — never leave it on the root:
  // - games present: the grid's first tile. Safe because the grid only renders once
  //   games.length > 0, i.e. exactly when this branch runs, so the child it delegates to is
  //   guaranteed to exist.
  // - no games (including a failed scan, which resolves to []): the Back button, which is
  //   unconditionally rendered below the empty state regardless of game count, so it's always
  //   there to target. (The empty state itself — "No installed games found" — is text-only, no
  //   focusable element in it.) Previously this re-targeted the root, betting on trackChildren
  //   delegation; CDP measurement on Library's equivalent empty-catalog case showed that lands
  //   on and stays on the empty container itself, so target the Back button directly instead.
  const didAutoFocusRef = useRef(false);
  useEffect(() => {
    if (games !== null && !didAutoFocusRef.current) {
      didAutoFocusRef.current = true;
      setFocus(games.length > 0 ? GRID_FOCUS_KEY : BACK_FOCUS_KEY);
    }
  }, [games]);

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
        {/* "Add a game" is visible in BOTH the empty and populated states below — it's the way
            OUT of the empty state when neither Steam nor Epic is installed on this device. */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Games</h1>
          <AddGameButton onPress={startAdd} focusKey={ADD_GAME_FOCUS_KEY} />
        </div>
        {games.length > 0 && (
          <p className="mt-2 text-[0.85em] text-muted">
            {games.length} installed {games.length === 1 ? 'game' : 'games'}
          </p>
        )}

        {addingExec && (
          <AddGameRow exec={addingExec} name={addName} onNameChange={setAddName}
            onConfirm={confirmAdd} onCancel={cancelAdd} error={addError} />
        )}

        {games.length === 0 ? (
          <div className="mt-8 rounded-tile border border-line bg-surface/40 px-6 py-14 text-center">
            <p className="font-display text-[1.05em] text-fg">No installed games found.</p>
            <p className="mt-1 text-[0.85em] text-muted">
              Loadkit reads Steam&apos;s and Epic&apos;s library manifests on this device — if
              neither is installed here, nothing will show until one is. Or add one directly with
              the button above.
            </p>
          </div>
        ) : (
          <div className="mt-8">
            <GamesGrid games={games} onOpenRecipe={onOpenRecipe} onLibraryChange={loadLibrary} />
          </div>
        )}

        <BackButton onPress={onBack} focusKey={BACK_FOCUS_KEY} />
      </div>
    </FocusProvider>
  );
}
