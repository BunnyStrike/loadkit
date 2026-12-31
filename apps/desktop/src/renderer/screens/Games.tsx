import { withoutCatalogGuidance } from '../lib/unavailable-catalog';
import { GameCatalogNotice } from '../components/ReadOnlyCatalog';
import { BattleNetLauncher } from '../components/BattleNetLauncher';
import { isEditing } from '../input/navigation';
import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { LibraryGame, GameLibraryEntry, GameStatus, RecipeEntry } from '@shared/types';
import { isInstalledLibraryGame, libraryIdentity, libraryGameKey } from '@shared/types';
import { worksOnAppleSilicon } from '../../shared/apple-silicon';
import { useAtom, useAtomValue } from 'jotai';
import { platformAtom } from '../input/inputMode';
import { useAskToInstallMod } from '../lib/modPlay';
import { MOD_BADGE, isModEntry, modTileState } from '../lib/modTile';
import { GamesFilterBar } from '../components/GamesFilterBar';
import { applyGamesFilter, gamesFilterAtom } from '../lib/gamesFilter';
import { hasSavedOwnership, isSyncedOwnership, ownershipCheckedAt } from '../lib/steamOwnership';
import { CoverArt } from '../components/CoverArt';
import { STORE_LABEL, gameArt } from '../lib/gameDisplay';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import { FocusProvider } from '../lib/FocusProvider';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
import { Screen } from '../components/Screen';
import { FocusButton } from '../components/FocusButton';
import { useLaunchHint } from '../lib/useLaunchHint';
import { fixCount } from '../lib/gameHelp';
import { StatusChip } from '@novalite/rig-ui';
import { tileStatus } from '../lib/tileStatus';
import { ownedPlaytime } from '../lib/playtime';
import { seenFixes } from '../lib/seenFixes';
import { usePinnedGames } from '../lib/usePinnedGames';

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
const compositeId = libraryGameKey;


// `Grid` / `FocusableTile` (used by Library) are typed directly to `AppEntry` — they render an
// app catalog entry, not a Steam install joined to a recipe catalog row. Rather than force a
// `LibraryGame` through that shape (or loosen those components' types for one caller), this tile
// is built by hand, deliberately mirroring FocusableTile's structure, classes, and focus wiring
// (`focus-ring`, `is-focused`, the same CoverArt + gradient + label layout) so it looks and
// navigates identically. CoverArt itself IS reused directly — it was already generic; so is the
// `useFocusScroll` hook — GameTile wires it into `onFocus` the same way FocusableTile does, so
// this grid centers the focused row inside `<main data-scroll-viewport>` too.
const GameTile = memo(function GameTile({ entry, status, onOpenRecipe, onOpenGameDetails, onLaunch, onLibraryChange, pinned, onSetPinned, newFixes }: {
  entry: GameLibraryEntry; status: GameStatus | undefined; pinned: boolean; newFixes: number; onSetPinned: (gameKey: string, on: boolean) => void; onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => void;
  onOpenGameDetails: (entry: GameLibraryEntry) => void;
  onLaunch: (entry: LibraryGame) => Promise<{ ok: boolean; notice?: string }>;
  onLibraryChange: () => void;
}) {
  const isMod = isModEntry(entry);
  const os = useAtomValue(platformAtom).os;
  const askInstall = useAskToInstallMod();
  // A mod's tile says where it stands on this device; a game's says what Loadkit knows of its fixes.
  const modState = isMod ? modTileState(entry, os) : null;
  const chip = modState ?? tileStatus(entry, status);
  const playtime = ownedPlaytime(entry.owned);
  const recipes = entry.applicableRecipes;
  const count = fixCount(entry);
  const id = compositeId(entry);
  const identity = libraryIdentity(entry);
  // A pushed test game (LOAD-181) is removed from Settings > Developer, where its builds are listed.
  const isManual = entry.installed?.store === 'manual' && !entry.installed.appId.startsWith('pushed:');
  // The apply engine (RecipeView) needs to know WHERE to apply a fix (installDir) and WHICH
  // game's journal entry it belongs to (gameKey) — neither is on RecipeEntry itself, so both
  // travel alongside it from here, the one place that actually has the InstalledGame. `gameKey`
  // is deliberately the same `store:appId` composite as `id` above (compositeId), not a new
  // format — the apply-engine journal doesn't need a third identity scheme.
  const ctx = entry.installed ? { installDir: entry.installed.installDir, gameKey: id } : null;
  // Cards always open the game page so Guides and other tabs stay discoverable.
  // The context menu retains the direct shortcut for a single applicable fix.
  const openGame = () => onOpenGameDetails(entry);
  const openFixes = () => {
    if (ctx && count === 1) { onOpenRecipe(recipes[0], ctx); return; }
    openGame();
  };

  // Quick launch still uses the app's pre-launch policy and shows failures on the card.
  const { hint: launchHint, run: runLaunch } = useLaunchHint();
  const launch = () => {
    if (!isInstalledLibraryGame(entry)) { onOpenGameDetails(entry); return; }
    runLaunch(() => onLaunch(entry));
  };

  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey } = useFocusable({ onEnterPress: openGame, onFocus: centerOnFocus });
  const onHoverFocus = useHoverFocus(focusKey);

  // Remove is only offered for a manually-added entry — a Steam/Epic/GOG row is owned by that
  // store, not by manual-games-store.ts, so `removeManualGame` would silently no-op on its id
  // (a different id space entirely). Fail-soft like `launch` above: a rejected/failed removal
  // leaves the tile exactly as it was rather than throwing through the focus-navigation tree.
  const [removeHint, setRemoveHint] = useState<string | null>(null);
  const remove = () => {
    setRemoveHint(null);
    if (!window.loadkit?.removeManualGame) return;
    window.loadkit.removeManualGame(identity.appId)
      .then(onLibraryChange)
      .catch(() => setRemoveHint("Couldn't remove"));
  };

  // Right-click and the controller secondary action share this menu.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuReturnFocus = useRef(focusKey);
  const focusedRef = useRef(focused);
  useEffect(() => { focusedRef.current = focused; });
  useEffect(() => {
    const openMenu = (event: KeyboardEvent) => {
      if (menu || !focusedRef.current || event.key !== 'x' || event.repeat || event.isComposing || isEditing(event.target)) return;
      event.preventDefault();
      menuReturnFocus.current = focusKey;
      const rect = ref.current?.getBoundingClientRect();
      if (rect) setMenu({ x: rect.left, y: rect.top });
    };
    window.addEventListener('keydown', openMenu);
    return () => window.removeEventListener('keydown', openMenu);
  }, [menu, focusKey, ref]);
  const closeMenu = () => { setMenu(null); setFocus(menuReturnFocus.current); };
  // Installing a mod from its tile opens its page and goes straight to the install preview (which asks before anything is changed).
  const installMod = () => { askInstall(identity.appId); openGame(); };
  const menuItems: ContextMenuItem[] = [
    { label: entry.installed?.store === 'battlenet' ? 'Open Battle.net' : entry.installed ? 'Launch' : isMod ? 'Mod details' : 'Game details', onSelect: launch },
  ];
  // A mod has no fixes to open; its page is its details.
  if (isMod) { if (entry.installed) menuItems.push({ label: 'Mod details', onSelect: openGame }); }
  else {
    menuItems.push({ label: count > 0 ? 'Fixes & mods' : 'Details', onSelect: openFixes });
    // Keep the quick single-fix path, but give Guides and Benchmark an explicit home.
    if (entry.installed && count === 1) menuItems.push({ label: 'Game details', onSelect: () => onOpenGameDetails(entry) });
  }
  menuItems.push({ label: pinned ? 'Unpin' : 'Pin', onSelect: () => onSetPinned(id, !pinned) });
  if (isManual) menuItems.push({ label: 'Remove', danger: true, onSelect: remove });
  if (modState?.canInstall) menuItems.push({ label: 'Install on this device', onSelect: installMod });

  return (
    <div className="relative" style={{ width: 'var(--tile)' }}
      onContextMenu={(e) => { e.preventDefault(); menuReturnFocus.current = focusKey; setMenu({ x: e.clientX, y: e.clientY }); }}>
      <button ref={ref} data-focusable="true" onClick={openGame} onMouseEnter={onHoverFocus}
        className={`focus-ring group block w-full overflow-hidden rounded-tile border border-line bg-surface text-left
          transition hover:border-line-strong hover:shadow-[0_14px_34px_-18px_rgba(0,0,0,0.85)] ${focused ? 'is-focused' : ''}`}>
        <div className="relative transition duration-200 group-hover:brightness-[1.08]">
          <CoverArt name={identity.name} art={gameArt(entry)} kind="cover-2:3" className="aspect-[2/3] w-full" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3
            bg-gradient-to-t from-[rgba(8,9,12,0.94)] via-[rgba(8,9,12,0.35)] to-transparent" />
          {/* Per-tile source badge — same top-left "badge slot" FocusableTile uses for its
              category chip, but token-styled (bg-surface/text-muted/border-line) rather than
              FocusableTile's hardcoded rgba/white — this one follows the palette tokens
              rather than baking in one set of colors. */}
          <span data-testid={`game-badge-${id}`}
            className="absolute left-2 top-2 rounded-full border border-line bg-surface/90 px-2 py-0.5
              text-[0.6em] font-medium uppercase tracking-wider text-muted backdrop-blur-xs">
            {isMod ? MOD_BADGE : STORE_LABEL[identity.store]}
          </span>
          <div className="absolute inset-x-0 bottom-0 p-2.5">
            <div className="truncate font-display text-[0.92em] font-semibold leading-tight text-fg">
              {identity.name}
            </div>
            {worksOnAppleSilicon(entry.game?.appleSilicon, identity.store, 'verified')
              ? <div className="mt-1 text-[0.65em] font-semibold text-accent">Apple Silicon · Loadkit verified</div>
              : worksOnAppleSilicon(entry.game?.appleSilicon, identity.store, 'reported')
                ? <div className="mt-1 text-[0.65em] text-muted">Apple Silicon · Reported working</div> : null}
            <div className="mt-1 flex flex-wrap gap-1">
              <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
              {newFixes > 0 && !status?.installing && !status?.needsRepair
                ? <StatusChip tone="accent">{newFixes === 1 ? 'New fix' : `${newFixes} new fixes`}</StatusChip> : null}
            </div>
            {isMod ? null : <div className="mt-1 truncate text-[0.72em] text-muted">{STORE_LABEL[identity.store]}{playtime ? ` · ${playtime}` : ''}</div>}
            {hasSavedOwnership(entry.owned) && entry.owned && isSyncedOwnership(entry.owned) && <div className="mt-1 text-[0.65em] text-muted">
              Saved ownership · Last checked: {ownershipCheckedAt(entry.owned)}
              {(entry.owned.status === 'unavailable' || entry.owned.status === 'error' || entry.owned.status === 'expired' || entry.owned.source === 'unavailable') && ` · ${STORE_LABEL[identity.store]} library unavailable`}
            </div>}
            {launchHint && <div className="truncate text-[0.68em] text-muted">{launchHint}</div>}
            {removeHint && <div className="truncate text-[0.68em] text-muted">{removeHint}</div>}
          </div>
        </div>
      </button>
      {modState?.canInstall && (
        <div className="mt-1.5">
          <FocusButton focusKey={`games-mod-install::${id}`} variant="secondary" hoverFocus onPress={installMod}>Install on this device</FocusButton>
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={closeMenu} />}
    </div>
  );
}, (a, b) => a.entry === b.entry && sameStatus(a.status, b.status) && a.onOpenRecipe === b.onOpenRecipe
  && a.onOpenGameDetails === b.onOpenGameDetails && a.onLaunch === b.onLaunch && a.onLibraryChange === b.onLibraryChange
  && a.pinned === b.pinned && a.newFixes === b.newFixes && a.onSetPinned === b.onSetPinned);

/** Status pushes arrive as fresh objects every time; only a changed field should re-render a tile. */
function sameStatus(a: GameStatus | undefined, b: GameStatus | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.needsRepair === b.needsRepair && a.updateReady === b.updateReady && a.unappliedFixes === b.unappliedFixes
    && a.installing?.percent === b.installing?.percent && a.installing?.queued === b.installing?.queued
    && !a.installing === !b.installing;
}

// appliedIds is [] on purpose: unappliedFixIds already excludes applied fixes.
function newFixesFor(entry: GameLibraryEntry, statuses: Record<string, GameStatus>): number {
  const key = libraryGameKey(entry);
  return seenFixes.newFixes(key, statuses[key]?.unappliedFixIds ?? [], []).length;
}

function GamesGrid({ games, statuses, pinned, onSetPinned, onOpenRecipe, onOpenGameDetails, onLaunch, onLibraryChange }: {
  games: GameLibraryEntry[]; statuses: Record<string, GameStatus>; pinned: Set<string>; onSetPinned: (gameKey: string, on: boolean) => void; onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => void;
  onOpenGameDetails: (entry: GameLibraryEntry) => void;
  onLaunch: (entry: LibraryGame) => Promise<{ ok: boolean; notice?: string }>;
  onLibraryChange: () => void;
}) {
  const { ref, focusKey } = useFocusable({
    focusKey: GRID_FOCUS_KEY, trackChildren: true, saveLastFocusedChild: true,
  });
  // Tiles are memoised, so hand them callbacks whose identity never changes (they read the latest props).
  const latest = useRef({ onOpenRecipe, onOpenGameDetails, onLaunch, onLibraryChange, onSetPinned });
  useEffect(() => { latest.current = { onOpenRecipe, onOpenGameDetails, onLaunch, onLibraryChange, onSetPinned }; });
  const [stable] = useState(() => ({
    onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => latest.current.onOpenRecipe(recipe, ctx),
    onOpenGameDetails: (entry: GameLibraryEntry) => latest.current.onOpenGameDetails(entry),
    onLaunch: (entry: LibraryGame) => latest.current.onLaunch(entry),
    onLibraryChange: () => latest.current.onLibraryChange(),
    onSetPinned: (gameKey: string, on: boolean) => latest.current.onSetPinned(gameKey, on),
  }));
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="grid gap-[var(--gap)]"
        style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
        {games.map((entry, i) => (
          // Composite `store:appId` — appIds are only unique WITHIN a store, and the library now
          // merges Steam + Epic (Task 1/3), so two entries can otherwise collide on this key.
          <div key={compositeId(entry)} className="tile-in"
            style={{ '--stagger': `${Math.min(i, 22) * 26}ms` } as CSSProperties}>
            <GameTile entry={entry} status={statuses[libraryGameKey(entry)]} pinned={pinned.has(compositeId(entry))} newFixes={newFixesFor(entry, statuses)} onSetPinned={stable.onSetPinned} onOpenRecipe={stable.onOpenRecipe}
              onOpenGameDetails={stable.onOpenGameDetails} onLaunch={stable.onLaunch}
              onLibraryChange={stable.onLibraryChange} />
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
  // resolves) — otherwise focus is left stranded on the now-unmounted Add button. (The inline
  // recipe picker used to hit the same trap and fix it the same way; it was removed when the
  // per-game details screen replaced it, but the hazard is generic to any control that
  // unmounts the thing holding focus.)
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
  // Natural width (self-start) under the empty card; it is still the screen's one focus target there.
  return <FocusButton variant="ghost" focusKey={focusKey} onPress={onPress} className="mt-8 self-start">Back</FocusButton>;
}

function LibraryControl({ label, focusKey, onPress, busy = false }: {
  label: string; focusKey: string; onPress: () => void; busy?: boolean;
}) {
  // A busy control stays focusable (so D-pad focus is not dropped) but inert.
  return <FocusButton focusKey={focusKey} variant="ghost" ariaDisabled={busy || undefined} hoverFocus
    onPress={() => { if (!busy) onPress(); }}>
    {label}
  </FocusButton>;
}

export function Games({
  query = '',
  onOpenRecipe,
  onOpenGameDetails,
  onLaunch,
  onBack,
}: {
  query?: string;
  onOpenRecipe: (recipe: RecipeEntry, ctx: { installDir: string; gameKey: string }) => void;
  onOpenGameDetails: (entry: GameLibraryEntry) => void;
  onLaunch: (entry: LibraryGame) => Promise<{ ok: boolean }>;
  onBack: () => void;
}) {
  const [filter, setFilter] = useAtom(gamesFilterAtom);
  const [statuses, setStatuses] = useState<Record<string, GameStatus>>({});
  const [recents, setRecents] = useState<Record<string, string>>({});
  const pins = usePinnedGames();
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const requestId = useRef(0);
  useEffect(() => window.loadkit.onGameStatusesChanged?.(setStatuses), []);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => window.loadkit.getGameRecents?.()).then((rows) => {
      if (live && rows) setRecents(Object.fromEntries(rows.map((r) => [r.key, r.at])));
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const [games, setGames] = useState<GameLibraryEntry[] | null>(null);
  // Baseline what already exists so a fresh install shows no "New fix". Only once the library has
  // loaded and the status map covers it. seen-fixes baselines per game: the first time a game shows
  // up with fix ids (a store connected later, a partial first map) its ids are baseline, not new.
  useEffect(() => {
    if (!games || !games.some((g) => statuses[libraryGameKey(g)])) return;
    seenFixes.seed(Object.fromEntries(Object.entries(statuses).map(([key, s]) => [key, s.unappliedFixIds ?? []])));
  }, [games, statuses]);

  // Lifted out of the mount-only effect it used to be (Task 4) so add/remove can re-run it —
  // without this, a freshly added or removed manual game only shows up after a restart. The
  // `live` unmount-guard from the original effect becomes a ref here, since this function now
  // outlives any single effect invocation and is called imperatively, not just once on mount.
  const liveRef = useRef(true);
  useEffect(() => { liveRef.current = true; return () => { liveRef.current = false; }; }, []);
  const loadLibrary = useCallback(() => {
    const id = ++requestId.current;
    setRefreshing(true);
    setLoadError(false);
    const current = () => liveRef.current && id === requestId.current;
    Promise.resolve().then(() => window.loadkit.getGameLibrary())
      .then((g) => { if (current()) setGames(g); })
      .catch(() => { if (current()) { setLoadError(true); setGames((previous) => previous?.map(row => withoutCatalogGuidance(row)) ?? []); } })
      .finally(() => { if (current()) setRefreshing(false); });
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) loadLibrary(); });
    return () => { active = false; };
  }, [loadLibrary]);

  useEffect(() => window.loadkit.onGameCatalogChanged?.(loadLibrary), [loadLibrary]);
  useEffect(() => window.loadkit.onLibraryChanged?.(loadLibrary), [loadLibrary]);

  // Continue bounded public-metadata batches while this screen is open. Keep the
  // current cards usable and discard stale results after navigation or manual refresh.
  useEffect(() => {
    if (refreshing || loadError || !games?.some(entry => entry.storeMetadata?.loading)) return;
    let active = true;
    const timer = setTimeout(() => {
      const id = ++requestId.current;
      window.loadkit.getGameLibrary().then(next => {
        if (active && liveRef.current && id === requestId.current) setGames(next);
      }).catch(() => {
        if (active && liveRef.current && id === requestId.current) { setLoadError(true); setGames(previous => previous?.map(row => withoutCatalogGuidance(row)) ?? []); }
      });
    }, 3000);
    return () => { active = false; clearTimeout(timer); };
  }, [games, refreshing, loadError]);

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
    focusKey: 'games-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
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

  // Unpinning the only pinned game under the Pinned filter empties the grid and takes the focused
  // tile with it. Main pushes the shrunk list at once, so focus goes to the filter's own segment on
  // that render, never after the request.
  const pendingUnpin = useRef<string | null>(null);
  useEffect(() => {
    const key = pendingUnpin.current;
    if (key === null || pins.keySet.has(key)) return;
    pendingUnpin.current = null;
    setFocus('games-bar::status::pinned');
  }, [pins.keySet]);

  if (games === null) {
    return (
      <FocusProvider value={focusKey}>
        <Screen ref={ref} width="bleed" className="px-shell text-muted">Scanning your library…</Screen>
      </FocusProvider>
    );
  }

  const setPinned = (gameKey: string, on: boolean) => {
    if (!on && filter.status === 'pinned' && pins.keys.length === 1 && pins.keys[0] === gameKey) pendingUnpin.current = gameKey;
    void pins.setPinned(gameKey, on).then((ok) => { if (!ok) pendingUnpin.current = null; });
  };

  const modRows = games.filter(isModEntry);
  const gameRows = games.filter((entry) => !isModEntry(entry));
  const search = query.trim().toLocaleLowerCase();
  const visibleGames = applyGamesFilter(games, filter, statuses, recents, pins.keySet)
    .filter((entry) => libraryIdentity(entry).name.toLocaleLowerCase().includes(search));
  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="px-shell">
        {/* "Add a game" is visible in BOTH the empty and populated states below — it's the way
            OUT of the empty state when neither Steam nor Epic is installed on this device. */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Games</h1>
          <div className="flex flex-wrap gap-2">
            <BattleNetLauncher />
            <LibraryControl label={refreshing ? 'Refreshing…' : 'Refresh'} focusKey="games-refresh" onPress={loadLibrary} busy={refreshing} />
            <AddGameButton onPress={startAdd} focusKey={ADD_GAME_FOCUS_KEY} />
          </div>
        </div>
        <GameCatalogNotice />
        {games.length > 0 && (
          <p className="mt-2 text-[0.85em] text-muted">
            {gameRows.length} {gameRows.length === 1 ? 'game' : 'games'} · {gameRows.filter((entry) => entry.installed).length} installed
            {modRows.length > 0 ? ` · ${modRows.length} ${modRows.length === 1 ? 'mod' : 'mods'}` : ''}
          </p>
        )}

        {pins.notice && <p role="status" className="mt-2 text-[0.8em] text-muted">{pins.notice}</p>}
        <GamesFilterBar filter={filter} onChange={setFilter} />
        <p role="status" className="mt-3 text-[0.8em] text-muted">{visibleGames.length} of {games.length} {modRows.length > 0 ? '' : 'games '}shown</p>
        {loadError && <p role="alert" className="mt-2 text-[0.8em] text-muted">Couldn't refresh your library. Try Refresh again. Any games already shown have been kept.</p>}

        {addingExec && (
          <AddGameRow exec={addingExec} name={addName} onNameChange={setAddName}
            onConfirm={confirmAdd} onCancel={cancelAdd} error={addError} />
        )}

        {visibleGames.length === 0 ? (
          <div className="mt-8 rounded-tile border border-line bg-surface/40 px-6 py-14 text-center">
            <p className="font-display text-[1.05em] text-fg">{games.length === 0 ? 'No games found.' : 'No games match your search and filters.'}</p>
            <p className="mt-1 text-[0.85em] text-muted">
              {games.length === 0 ? 'Connect Steam, Epic or GOG in Account to see owned games, or add a game above.' : 'Try another name or clear the filters.'}
            </p>
          </div>
        ) : (
          <div className="mt-8">
            <GamesGrid games={visibleGames} statuses={statuses} pinned={pins.keySet} onSetPinned={setPinned} onOpenRecipe={onOpenRecipe}
              onOpenGameDetails={onOpenGameDetails} onLaunch={onLaunch}
              onLibraryChange={loadLibrary} />
          </div>
        )}

        <BackButton onPress={onBack} focusKey={BACK_FOCUS_KEY} />
      </Screen>
    </FocusProvider>
  );
}
