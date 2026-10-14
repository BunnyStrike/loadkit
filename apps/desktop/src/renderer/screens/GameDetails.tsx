import { isSignedCatalogRow, withoutCatalogGuidance } from '../lib/unavailable-catalog';
import { RecipeRecovery } from '../components/RecipeRecovery';
import { ReadOnlyCatalogDetails } from '../components/ReadOnlyCatalog';
import { BattleNetLauncher } from '../components/BattleNetLauncher';
import { AppleSilicon } from '../components/AppleSilicon';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusable, setFocus, getCurrentFocusKey, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import type { LibraryGame, GameLibraryEntry, OwnedLibraryGame, RecipeApplyStatus, RecipeEntry } from '@shared/types';
import { KNOWN_RECIPE_CATEGORIES, isInstalledLibraryGame } from '@shared/types';
import { TIP_PANEL_TITLE } from '@shared/submission';
import { FocusProvider } from '../lib/FocusProvider';
import { useAtomValue, useSetAtom } from 'jotai';
import { pressPlayAtom } from '../lib/pressPlay';
import { platformAtom } from '../input/inputMode';
import type { BenchmarkTarget } from '@shared/bench-types';
import { TabStrip, type TabDef } from '../components/TabStrip';
import { Benchmark, BenchmarkAffordance } from './Benchmark';
import { useFocusScroll } from '../lib/useFocusScroll';
import { hasSavedOwnership, ownershipCheckedAt } from '../lib/steamOwnership';
import { GameHero } from '../components/GameHero';
import { gameArt } from '../lib/gameDisplay';
import { RigReadout } from '../components/RigReadout';
import { TipPanel } from './TipPanel';
import { Guides } from './Guides';
import { readAutoApply, setAutoApply } from '../lib/prelaunch';
import type { ManagedGameInstall } from '@shared/game-install';
import { LaunchSettings } from './LaunchSettings';
import { useLaunchSummary } from '../lib/useLaunchSummary';
import { launchFailureHint, switchingHint, useLaunchHint, type LaunchOutcome } from '../lib/useLaunchHint';

const loadGuides = () => window.loadkit.getGuides();

// Same "no themed token for this" idiom RecipeView and Login already use, rather than
// inventing a token for one screen.
const WARN = 'text-[color:var(--danger,#ff5f6d)]';
const WARN_BORDER = 'border-[color:var(--danger,#ff5f6d)]';

export type RecipeCtx = { installDir: string; gameKey: string };

/** Which section a category belongs to. `fix` and `patch` share one — from a user's point of
 *  view "something that makes the game work properly" is one idea, and splitting it three ways
 *  would make a two-recipe game look like a filing cabinet. `mod` is genuinely different: it
 *  changes the game rather than repairing it. */
function sectionFor(category: string): 'fixes' | 'mods' | 'unknown' {
  if (category === 'fix' || category === 'patch') return 'fixes';
  if (category === 'mod') return 'mods';
  return 'unknown';
}

function Badge({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' | 'ok' }) {
  const cls =
    tone === 'warn' ? `${WARN} ${WARN_BORDER}`
      : tone === 'ok' ? 'text-info border-info'
        : 'text-muted border-line';
  return (
    <span className={`rounded-sm2 border px-1.5 py-0.5 text-[0.7em] uppercase tracking-wide ${cls}`}>
      {children}
    </span>
  );
}

/** A recipe whose category this build does not know. It must still RENDER — silently dropping
 *  it leaves someone believing they have seen everything that applies to their game, which is
 *  the same reasoning KNOWN_STEP_KINDS already encodes for steps. It is deliberately NOT
 *  openable: this build cannot be trusted to render a category it has never heard of. */
function UnknownCategoryRow({ recipe }: { recipe: RecipeEntry }) {
  return (
    <li className={`rounded-sm2 border ${WARN_BORDER} p-2.5 text-[0.85em] ${WARN}`}>
      <div className="font-semibold">{recipe.title}</div>
      <div className="mt-0.5">This needs a newer version of Loadkit ({recipe.category}).</div>
    </li>
  );
}

export const recipeRowFocusKey = (recipeId: string): string => `game-details::recipe::${recipeId}`;

function RecipeRow({
  recipe, ctx, onOpenRecipe, applied,
}: {
  recipe: RecipeEntry; ctx: RecipeCtx;
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  applied?: RecipeApplyStatus;
}) {
  const centerOnFocus = useFocusScroll();
  // An earlier version passed `autoRestoreFocus: autoFocus` here believing it meant "focus me
  // on mount". It does not (it is Norigin's unmount-restore-to-parent switch), which is one of
  // the reasons nothing on this screen was ever focused. Mount focus is the screen's job below.
  const { ref, focused } = useFocusable({
    focusKey: recipeRowFocusKey(recipe.id),
    onEnterPress: () => onOpenRecipe(recipe, ctx),
    onFocus: centerOnFocus,
  });

  return (
    <li>
      <button
        ref={ref as React.RefObject<HTMLButtonElement>}
        type="button"
        data-focusable="true"
        onClick={() => onOpenRecipe(recipe, ctx)}
        className={`focus-ring w-full rounded-sm2 border p-2.5 text-left transition
          ${focused ? 'border-info bg-surface-2 is-focused' : 'border-line bg-surface'}`}
      >
        <div className="flex items-baseline gap-2">
          <span className="font-display text-[0.95em] font-semibold text-fg">{recipe.title}</span>
          <Badge>{recipe.category}</Badge>
          {/* The risk badge is not decoration: a user is about to be shown a tool that works
              around a copy-protection mechanism, and that should be legible before they open
              it, not after. */}
          {recipe.riskClass === 'drm-adjacent' ? <Badge tone="warn">DRM</Badge> : null}
          {applied?.installState === 'installed' ? <Badge tone="ok">Installed</Badge> : null}
          {applied?.removedSinceApplied ? <Badge tone="warn">Removed since applied</Badge> : null}
          {applied?.installState === 'finishing' ? <Badge>Finishing a fix you applied</Badge> : null}
          {!applied?.removedSinceApplied && applied?.installState === 'partial' ? <Badge tone="warn">Partly installed</Badge> : null}
          {applied?.installState === 'waiting-first-launch' ? <Badge>Waiting for first launch</Badge> : null}
          {applied?.installState === 'not-installed' && !applied.removedSinceApplied ? <Badge>Not installed</Badge> : null}
        </div>
        {/* A patch or mod has no `problem` — it is absent, not empty, so nothing renders. */}
        {recipe.problem ? (
          <div className="mt-1 text-[0.82em] text-muted">{recipe.problem}</div>
        ) : null}
        {applied?.updatedUpstream ? (
          <div className={`mt-1 text-[0.78em] ${WARN}`}>Updated since you applied it.</div>
        ) : null}
      </button>
    </li>
  );
}

function Section({
  title, recipes, ctx, onOpenRecipe, status,
}: {
  title: string; recipes: RecipeEntry[]; ctx: RecipeCtx;
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  status: Record<string, RecipeApplyStatus>;
}) {
  if (recipes.length === 0) return null;
  return (
    <section className="mt-5">
      <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">{title}</h2>
      <ul className="mt-2 space-y-1.5">
        {recipes.map((recipe) => (
          <RecipeRow key={recipe.id} recipe={recipe} ctx={ctx} onOpenRecipe={onOpenRecipe}
            applied={status[recipe.id]} />
        ))}
      </ul>
    </section>
  );
}

/** Everything Loadkit knows about ONE installed game: what can be fixed, patched or modded,
 *  and whether it has been applied.
 *
 *  This screen exists because there was nowhere to look. `GameTile.openDetails()` opened a
 *  recipe directly at one, expanded an inline picker at more than one, and `return`ed at zero —
 *  a dead affordance on exactly the games a user is most likely to be asking about. */
/**
 * Play, as its own component so its `useFocusable` and its DOM element are created and
 * destroyed together.
 *
 * It used to be a hook called unconditionally beside a button rendered only `{onLaunch ? … }`.
 * With no `onLaunch` — every caller that cannot launch — Norigin held a focusable named
 * `game-details::play` whose node was null: layout (0,0), which sits "above" and "left of"
 * every real element, so UP or LEFT from anywhere on this screen could land on nothing and the
 * selector would vanish. That is the 0.1.23 defect (164 node-less focusables) in miniature, and
 * `GameDetails.test.tsx` asserts `nodelessFocusableKeys()` is empty precisely to catch it.
 */
function PlayButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: 'game-details::play', onEnterPress: onPress });
  return (
    <button
      ref={ref as React.RefObject<HTMLButtonElement>}
      type="button"
      data-focusable="true"
      onClick={onPress}
      className={`focus-ring flex items-center gap-2 rounded-sm2 bg-accent px-5 py-2 text-[0.95em] font-semibold text-accent-ink ${focused ? 'is-focused' : ''}`}
    >
      <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
      </svg>
      Play
    </button>
  );
}

function AutoFixesButton({ enabled, onChange }: { enabled: boolean; onChange: (next: boolean) => void }) {
  const { ref, focused } = useFocusable({ focusKey: 'game-details::automatic-fixes', onEnterPress: () => onChange(!enabled) });
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} type="button" data-focusable="true"
      aria-pressed={enabled} onClick={() => onChange(!enabled)}
      className={`focus-ring rounded-sm2 border px-4 py-2 text-[0.9em] ${focused ? 'border-info bg-surface-2 text-fg is-focused' : 'border-line-strong bg-surface-2/70 text-fg-2'}`}>
      Automatic fixes: {enabled ? 'On' : 'Off'}
    </button>
  );
}

/** "Running with <build> · N fixes on": opens the Launch tab. Its own component so nothing is
 *  registered with Norigin unless it actually renders (no node-less focusable). */
function RunningWithButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: 'game-details::running-with', onEnterPress: onPress });
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} type="button" data-focusable="true" onClick={onPress}
      className={`focus-ring rounded-sm2 border px-4 py-2 text-[0.9em] ${focused ? 'border-info bg-surface-2 text-fg is-focused' : 'border-line-strong bg-surface-2/70 text-fg-2'}`}>
      Running with {label}
    </button>
  );
}

function InstalledGameDetails({ entry, onOpenRecipe, onBack, onLaunch, mode = 'desktop' }: {
  entry: LibraryGame;
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  onBack: () => void;
  onLaunch?: (entry: LibraryGame) => Promise<LaunchOutcome> | void;
  // Which presentation Loadkit is currently running in - forwarded to TipPanel so its send form
  // (this task) and the later big-picture QR handoff (Task 11) render the right branch. Optional
  // and defaulting to 'desktop' so every EXISTING caller/test (none of which pass this) keeps
  // working unchanged.
  mode?: 'desktop' | 'big-picture';
}) {
  const { installed, game } = entry;
  // Which panel the strip is showing. 'fixes' always exists — it IS what this screen has always
  // been — so it is the default and the fallback when a tab disappears.
  const [tab, setTab] = useState<'fixes' | 'launch' | 'guides' | 'bench'>('fixes');
  /** Set by "Running with": LaunchSettings focuses its first control once loaded, then clears it.
   *  Any tab change clears it too, so a panel that never loaded can't steal focus later. */
  const [focusLaunchControl, setFocusLaunchControl] = useState(false);
  const [benchTarget, setBenchTarget] = useState<BenchmarkTarget | null>(null);
  const os = useAtomValue(platformAtom).os;
  const [epicHint, setEpicHint] = useState<string | null>(null);
  const [epicChoosing, setEpicChoosing] = useState(false);
  const openPressPlay = useSetAtom(pressPlayAtom);
  const hasLaunch = installed.store === 'gog' || installed.store === 'epic';
  const recipeCount = entry.applicableRecipes.length;
  const fixesLabel = recipeCount > 0 ? `Fixes & mods · ${recipeCount}` : 'Fixes & mods';
  // Guides and benchmarks need a catalog match. Without one, only Fixes & mods (and Launch)
  // remain and TabStrip hides a single tab.
  const tabs: TabDef[] = [
    { id: 'fixes', label: fixesLabel },
    ...(hasLaunch ? [{ id: 'launch', label: 'Launch' }] : []),
    ...(game ? [{ id: 'bench', label: 'Benchmark' }, { id: 'guides', label: 'Guides' }] : []),
  ];
  const showing = tabs.some((t) => t.id === tab) ? tab : 'fixes';
  // Re-read the build whenever the visible tab changes, so a pick made in Launch shows in the hero.
  const summary = useLaunchSummary(entry, showing);
  const ctx: RecipeCtx = {
    installDir: installed.installDir,
    // The SAME `store:appId` composite the tile and the apply journal already use — not a third
    // identity scheme.
    gameKey: `${installed.store}:${installed.appId}`,
  };

  const recipes = entry.applicableRecipes;
  const fixes = recipes.filter((r) => sectionFor(r.category) === 'fixes');
  const mods = recipes.filter((r) => sectionFor(r.category) === 'mods');
  const unknown = recipes.filter((r) => sectionFor(r.category) === 'unknown');

  // Applied state per recipe, read from the apply journal. Best-effort: a failed read leaves the
  // badge off rather than blanking the screen — the list of what's available is useful even
  // when we cannot say what has been applied.
  const [status, setStatus] = useState<Record<string, RecipeApplyStatus>>({});
  const fixesOn = Object.values(status).filter((s) => s.applied).length;
  const [automaticFixes, setAutomaticFixesState] = useState(() => readAutoApply(ctx.gameKey));
  const changeAutomaticFixes = (enabled: boolean) => {
    setAutoApply(ctx.gameKey, enabled);
    setAutomaticFixesState(enabled);
  };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    const api = window.loadkit?.recipeApplyStatus;
    if (!api) return;
    let cancelled = false;
    Promise.all(recipes.map((r) =>
      api({ recipe: r, ...ctx }).then((s) => [r.id, s] as const).catch(() => null)))
      .then((pairs) => {
        if (cancelled || !alive.current) return;
        const next: Record<string, RecipeApplyStatus> = {};
        for (const pair of pairs) if (pair) next[pair[0]] = pair[1];
        setStatus(next);
      })
      .catch(() => { /* best-effort, see above */ });
    return () => { cancelled = true; };
    // Keyed on the recipe ids rather than the array identity: applicableRecipes is rebuilt on
    // every library refresh, which would otherwise re-run this on every parent render.
  }, [recipes.map((r) => r.id).join(','), ctx.gameKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The same one line the Games tile shows under a launch: "Couldn't launch", or that an
  // automatic fix could not be applied and the game launched anyway.
  const { hint: launchHint, run: runLaunch, announce } = useLaunchHint();
  const launch = useCallback(() => {
    runLaunch(() => onLaunch?.(entry));
    // A Proton build switch is waiting for this Play (it may download for a while): say so while the launch prepares.
    const { store, appId, installDir } = entry.installed;
    if (store !== 'gog' && store !== 'epic') return;
    void Promise.resolve(window.loadkit?.launchProfile?.view(store, appId, installDir)).then((view) => {
      const next = view?.pendingRunner ? view.runners.find((r) => r.id === view.pendingRunner) : undefined;
      if (next) announce(switchingHint(next.label, next.downloadBytes));
    }).catch(() => {});
  }, [runLaunch, announce, onLaunch, entry]);
  const { ref: backRef, focused: backFocused } = useFocusable({
    focusKey: 'game-details::back',
    onEnterPress: onBack,
  });

  // The tip form (LOAD user-submissions Task 10). Local open-state, not a new App-level route:
  // TipPanel is self-contained (its own Cancel/Done close it) and swaps in for this screen's own
  // content, the same way RecipeView swaps in as a full route from Games.tsx.
  //
  // Rendered unconditionally below, regardless of recipe count. Games.tsx's `GameTile.openDetails`
  // no longer returns early at zero recipes (that dead-affordance fix already landed in
  // 7732c6c5, "patches & mods S2") - this button is the reason a zero-recipe game's Details
  // screen is worth opening at all now.
  const [tipOpen, setTipOpen] = useState(false);
  const { ref: tipRef, focused: tipFocused } = useFocusable({
    focusKey: 'game-details::tip',
    onEnterPress: () => setTipOpen(true),
  });

  // A REGISTERED root, like every other screen. Until 2026-09-07 this screen's FocusProvider
  // named a key ("game-details") nothing had registered, and nothing was focused on mount: the
  // tile that was pressed had unmounted, Norigin held a key with no owner, every D-pad press was
  // aborted, and the safety net's forced-focus fallback found no container to land on. Measured
  // on the Steam Machine with the Dead Space 2 details page open (0.1.25 nav trail: 13
  // recoveries via SN:ROOT, all no-ops). `forceFocus` is what gives that fallback a target.
  const { ref: rootRef, focusKey: rootKey } = useFocusable({
    focusKey: 'game-details-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  // Mount focus targets a LEAF the user can act on, in the order they read the page: the first
  // fix, else the first mod, else Play, else Back. Same reasoning as Library.tsx: a container
  // only delegates if a child is registered at that instant, so aim at the child.
  const initialFocusKey = fixes[0] ? recipeRowFocusKey(fixes[0].id)
    : mods[0] ? recipeRowFocusKey(mods[0].id)
      : onLaunch ? 'game-details::play' : 'game-details::back';
  useEffect(() => { setFocus(initialFocusKey); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (tipOpen) {
    return <TipPanel entry={entry} mode={mode} onClose={() => setTipOpen(false)} />;
  }

  return (
    <FocusProvider value={rootKey}>
      <div ref={rootRef} className="w-full">
        <GameHero name={installed.name} wide={Boolean(game)}
          art={gameArt(entry)}
          top={(
            <button
              ref={backRef as React.RefObject<HTMLButtonElement>}
              type="button"
              data-focusable="true"
              onClick={onBack}
              className={`focus-ring rounded-sm2 border px-2.5 py-1 text-[0.8em] ${backFocused ? 'border-info text-fg is-focused' : 'border-line text-muted'}`}
            >
              Back
            </button>
          )}>
          <div className="mt-1 text-[0.8em] text-muted">{installed.store === 'battlenet' ? 'Battle.net · Choose Play in the launcher; sign-in or updates may be required.' : installed.store}</div>
          {/* The install path is shown because every fix on this screen applies THERE, and a
              user with two copies (or a game on an SD card) has no other way to tell which
              one they are about to change. */}
          <div className="mt-0.5 break-all font-mono text-[0.72em] text-muted-2">{installed.installDir}</div>
          <div className="mt-4 flex items-center gap-2">
            {installed.store === 'battlenet' ? <BattleNetLauncher /> : onLaunch && !epicChoosing ? <PlayButton onPress={launch} /> : null}
            {summary ? <RunningWithButton
              label={fixesOn > 0 ? `${summary.runnerLabel} · ${fixesOn} ${fixesOn === 1 ? 'fix' : 'fixes'} on` : summary.runnerLabel}
              onPress={() => {
                setTab('launch');
                // The tab holds focus while the panel loads (and if it fails to); the panel then
                // moves it to its first control (spec §4).
                setFocus('game-details::tab::launch');
                setFocusLaunchControl(true);
              }} /> : null}
            {recipes.length > 0 ? <AutoFixesButton enabled={automaticFixes} onChange={changeAutomaticFixes} /> : null}
            {/* Rendered regardless of recipe count - see the note above `tipOpen`. */}
            <button
              ref={tipRef as React.RefObject<HTMLButtonElement>}
              type="button"
              data-focusable="true"
              data-testid="game-details-tip"
              onClick={() => setTipOpen(true)}
              className={`focus-ring rounded-sm2 border px-4 py-2 text-[0.9em] ${tipFocused ? 'border-info bg-surface-2 text-fg is-focused' : 'border-line-strong bg-surface-2/70 text-fg-2'}`}
            >
              {TIP_PANEL_TITLE}
            </button>
          </div>
          {launchHint && <p role="status" className="mt-2 truncate text-[0.8em] text-muted">{launchHint}</p>}
          {/* A Heroic-only Epic copy can be taken over; an already-managed one needs its cloud
              choice, repair and update controls. Its Play is the button above. */}
          {installed.store === 'epic' && os === 'linux' && !!window.loadkit?.epicInstall && (!installed.alsoIn || installed.managed) ? <>
            <EpicInstallControls entry={installed} launchEntry={entry} heroicInstalled={!installed.managed}
              showPlay={!installed.managed} onLaunch={onLaunch} onHint={setEpicHint} onChoosing={setEpicChoosing} />
            {epicChoosing && <p role="status" className="mt-2 text-muted">Choose which save to keep below.</p>}
            {epicHint && <p role="status" className="mt-2 text-muted">{epicHint}</p>}
          </> : null}
        </GameHero>

        <div className={game
          ? 'mx-auto grid w-full max-w-[72rem] gap-6 px-5 pb-5 lg:grid-cols-[minmax(0,1fr)_21em] lg:gap-10'
          : 'mx-auto w-full max-w-[52rem] px-5 pb-5'}>
        {/* The readout comes first in the DOM so a stacked (handheld-width) layout shows "how does
            it run here" straight under the hero; at lg it moves to the right-hand rail. */}
        {game ? (
          <div className="lg:col-start-2 lg:row-start-1 lg:pt-5">
            {/* Press Play: one press to the confirm sheet, which then runs and reports back. */}
            <RigReadout gameSlug={game.id} onRunBenchmark={os === 'macos' ? undefined
              : () => openPressPlay({ kind: 'sheet', gameSlug: game.id, gameName: installed.name })} />
          </div>
        ) : null}
        <div className={game ? 'min-w-0 lg:col-start-1 lg:row-start-1' : undefined}>
        {os === 'macos' ? <AppleSilicon records={entry.game?.appleSilicon} store={installed.store} recipes={entry.game?.recipes} /> : null}

        {/* The header above is the page's IDENTITY and stays put; only the panel below swaps —
            the same split Steam uses, where the hero and Play button sit above its own tabs. */}
        <TabStrip tabs={tabs} active={showing} focusKeyPrefix="game-details::tab"
          onSelect={(id) => { setFocusLaunchControl(false); setTab(id as 'fixes' | 'launch' | 'guides' | 'bench'); }} />

        {showing === 'guides' && game ? (
          <Guides embedded gameSlug={game.id} load={loadGuides}
            backLabel={`Back to ${installed.name}`} onBack={() => {
              setTab('fixes');
              setFocus('game-details::tab::guides');
              rootRef.current?.scrollIntoView?.({ block: 'start' });
            }} />
        ) : null}

        {showing === 'launch' && hasLaunch ? (
          <div className="mt-5"><LaunchSettings key={ctx.gameKey} store={installed.store as 'gog' | 'epic'} gameId={installed.appId} installDir={installed.installDir}
            focusFirstControlFrom={focusLaunchControl ? 'game-details::tab::launch' : undefined} onFocusedFirstControl={() => setFocusLaunchControl(false)} /></div>
        ) : null}

        {showing === 'fixes' ? (
          <>
            <ReadOnlyCatalogDetails catalog={game?.readOnlyCatalog} status={entry.catalogStatus} />
            {installed.store !== 'manual' && <RecipeRecovery key={ctx.gameKey} gameKey={ctx.gameKey} />}
            <Section title="Fixes and patches" recipes={fixes} ctx={ctx}
              onOpenRecipe={onOpenRecipe} status={status} />
            <Section title="Mods" recipes={mods} ctx={ctx}
              onOpenRecipe={onOpenRecipe} status={status} />

            {unknown.length > 0 ? (
              <section className="mt-5">
                <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">Not supported by this version</h2>
                <ul className="mt-2 space-y-1.5">
                  {unknown.map((r) => <UnknownCategoryRow key={r.id} recipe={r} />)}
                </ul>
              </section>
            ) : null}

            {/* Zero recipes is a NORMAL state, not an error or a blank panel. Naming the game
                makes it read as an answer to the question the user asked, rather than as a
                failure to load something. */}
            {recipes.length === 0 && !game?.readOnlyCatalog && catalogSettled(entry.catalogStatus) ? (
              <p className="mt-6 text-[0.88em] text-muted">
                Loadkit has no fixes, patches or mods for {installed.name} yet.
              </p>
            ) : null}
          </>
        ) : null}

        {/* `game` is non-null whenever this tab is reachable — the tabs array is built from it.
            Benchmarking an INSTALLED game is what this affordance is for; it has until now only
            been reachable from the catalog page, which cannot know whether you own the game. */}
        {showing === 'bench' && game ? (
          benchTarget ? (
            <Benchmark target={benchTarget} gameName={installed.name}
              onBack={() => setBenchTarget(null)} />
          ) : (
            <div className="mt-5">
              <BenchmarkAffordance gameSlug={game.id} os={os} onStart={setBenchTarget} />
            </div>
          )
        ) : null}
        </div>
        </div>
      </div>
    </FocusProvider>
  );
}

export { sectionFor, KNOWN_RECIPE_CATEGORIES };


function SteamInstallButton({ busy, install }: { busy: boolean; install: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: 'game-details::install', onEnterPress: install });
  return <button ref={ref} data-focusable="true" onClick={install} aria-busy={busy}
    className={`focus-ring mt-3 rounded-sm2 bg-accent px-4 py-2 text-accent-ink ${focused ? 'is-focused' : ''}`}>Install in Steam</button>;
}

function CancelInstallButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: 'game-details::cancel-install', onEnterPress: onPress });
  return <button ref={ref} data-focusable="true" onClick={onPress}
    className={`focus-ring rounded-sm2 border border-line px-4 py-2 text-muted ${focused ? 'is-focused' : ''}`}>Cancel installation</button>;
}

const ACTIVE_STATES: ManagedGameInstall['state'][] = ['queued', 'preflight', 'downloading', 'adopting', 'verifying', 'configuring'];

/** The progress bar and status line shared by every managed-install control (GOG, Epic). `text`
 *  overrides the per-state line for stores whose wording differs. */
function InstallStatus({ job, name = job.name, text }: { job: ManagedGameInstall; name?: string; text?: string }) {
  const active = ['queued', 'preflight', 'downloading', 'verifying', 'configuring'].includes(job.state);
  return <>
    {job.progress && active && <div role="progressbar" aria-label={`Installing ${name}`} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={job.progress.percent} className="mt-3 h-2 overflow-hidden rounded-full bg-surface-2">
      <div className="h-full bg-accent" style={{ width: `${job.progress.percent}%` }} />
    </div>}
    <p role="status" className="mt-2 text-muted">{text ?? { 'recovery-needed': job.message ?? 'Restore this installation before using it.', queued: job.message ?? 'Preparing the installation.', preflight: job.message ?? 'Checking your account, build and game folder.',
      adopting: job.message ?? 'Checking the existing game files.',
      downloading: job.message ?? (job.progress ? `Downloaded ${job.progress.percent}%.` : 'Downloading game files.'), verifying: job.message ?? 'Verifying the downloaded files.',
      configuring: job.message ?? 'Preparing the Play button.', ready: 'Installed and ready to play.', interrupted: 'Installation was interrupted. Your partial files are kept.',
      failed: job.message ?? 'Installation did not finish. Your partial files are kept.', canceled: 'Installation canceled. Your partial files are kept.' }[job.state]}</p>
  </>;
}

function GogInstallControls({ entry, onLaunch, onHint }: {
  entry: OwnedLibraryGame; onLaunch?: (entry: LibraryGame) => Promise<LaunchOutcome> | void; onHint: (value: string | null) => void;
}) {
  const [job, setJob] = useState<ManagedGameInstall | null>(null);
  const [preparing, setPreparing] = useState(false);
  const active = !!job && ['queued', 'preflight', 'downloading', 'verifying', 'configuring'].includes(job.state);
  const press = useCallback(async () => {
    if (preparing || active || job?.state === 'recovery-needed') return;
    if (job?.state === 'ready') {
      onLaunch?.({ ...entry, installed: { appId: entry.owned.appId, name: entry.owned.name,
        installDir: job.installDir, store: 'gog' } });
      return;
    }
    setPreparing(true); onHint(null);
    try {
      const next = job ? await window.loadkit.gameInstall.retry(job.id)
        : await window.loadkit.gameInstall.start(entry.owned.appId);
      setJob(next);
    } catch (error) {
      const raw = error instanceof Error ? error.message : '';
      const message = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
      onHint(message || 'The installation could not start. Check your GOG connection and game folder.');
    } finally { setPreparing(false); }
  }, [active, entry, job, onHint, onLaunch, preparing]);
  const { ref, focused } = useFocusable({ focusKey: 'game-details::install', onEnterPress: press });
  const cancel = useCallback(async () => {
    if (!job || !active) return;
    try { await window.loadkit.gameInstall.cancel(job.id); }
    catch { onHint('The installation could not be stopped. It may already have finished.'); }
  }, [active, job, onHint]);
  useEffect(() => {
    let live = true;
    void window.loadkit.gameInstall.get(entry.owned.appId).then(value => { if (live) setJob(value); }).catch(() => {});
    const unsubscribe = window.loadkit.gameInstall.onChanged(value => {
      if (value.gameId === entry.owned.appId) setJob(value);
    });
    return () => { live = false; unsubscribe(); };
  }, [entry.owned.appId]);
  const label = job?.state === 'recovery-needed' ? 'Recovery required' : job?.state === 'ready' ? 'Play'
    : job && ['failed', 'interrupted', 'canceled'].includes(job.state) ? 'Retry installation'
      : preparing ? 'Preparing installer…' : active ? `Installing${job?.progress ? ` ${job.progress.percent}%` : '…'}` : 'Install with Loadkit';
  return <div className="mt-3">
    <div className="flex flex-wrap gap-2">
      <button ref={ref} data-focusable="true" onClick={press} aria-busy={preparing || active} aria-disabled={preparing || active || job?.state === 'recovery-needed' || undefined}
        className={`focus-ring rounded-sm2 bg-accent px-4 py-2 text-accent-ink ${focused ? 'is-focused' : ''}`}>{label}</button>
      {active && <CancelInstallButton onPress={cancel} />}
    </div>
    {job && <InstallStatus job={job} name={entry.owned.name} />}
  </div>;
}

function InstallActionButton({ focusKey, label, onPress, primary = true, disabled = false, busy = false }: {
  focusKey: string; label: string; onPress: () => void; primary?: boolean; disabled?: boolean; busy?: boolean;
}) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
  return <button ref={ref} data-focusable="true" onClick={onPress} aria-busy={busy || undefined} aria-disabled={disabled || undefined}
    className={`focus-ring rounded-sm2 px-4 py-2 ${primary ? 'bg-accent text-accent-ink' : 'border border-line text-muted'} ${focused ? 'is-focused' : ''}`}>{label}</button>;
}

const EPIC_STATUS: Partial<Record<ManagedGameInstall['state'], string>> = {
  adopting: 'Registering the Heroic installation.',
  verifying: 'Checking every game file. Large games can take several minutes.',
};
const EPIC_ADOPT_NOTE = "Loadkit will check the game files and copy your saves. Heroic's copy is left as it is.";
/** The local side of a cloud-save choice is Heroic's save for an adopted game, else this device's own. */
const epicCloudNote = (adopted: boolean) => adopted
  ? 'Your Epic cloud save is newer than the save copied from Heroic. Choose which one to keep.'
  : 'Your Epic cloud save is newer than the save on this device. Choose which one to keep.';

/** Managed Epic install, adopt, cloud-choice, repair, update and Play. The primary slot always
 *  owns the `game-details::install` focus key so the screen can aim initial focus at it whatever
 *  state the job is in. `showPlay` is off where the surrounding screen already has its own Play. */
function EpicInstallControls({ entry, heroicInstalled, onLaunch, onHint, onChoosing, showPlay = true, launchEntry }: {
  entry: { appId: string; name: string }; heroicInstalled: boolean; showPlay?: boolean; onChoosing?: (choosing: boolean) => void;
  onLaunch?: (entry: LibraryGame) => Promise<LaunchOutcome> | void; onHint: (value: string | null) => void;
  launchEntry: LibraryGame | OwnedLibraryGame;
}) {
  const [job, setJob] = useState<ManagedGameInstall | null>(null);
  const [preparing, setPreparing] = useState(false);
  const appName = entry.appId;
  const api = window.loadkit.epicInstall;
  const active = !!job && ACTIVE_STATES.includes(job.state);
  const run = useCallback(async (call: () => Promise<ManagedGameInstall>, fallback: string) => {
    if (preparing) return;
    setPreparing(true); onHint(null);
    try { setJob(await call()); }
    catch (error) {
      const raw = error instanceof Error ? error.message : '';
      onHint(raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || fallback);
    } finally { setPreparing(false); }
  }, [onHint, preparing]);
  useEffect(() => {
    let live = true;
    let pushed = false; // a pushed update is newer than the initial read, which must not overwrite it
    void api.get(appName).then(value => { if (live && !pushed) setJob(value); }).catch(() => {});
    const unsubscribe = api.onChanged(value => { if (value.gameId === appName) { pushed = true; setJob(value); } });
    return () => { live = false; unsubscribe(); };
  }, [api, appName]);
  const cancel = useCallback(async () => {
    if (!job || !active) return;
    try { await api.cancel(job.id); }
    catch { onHint('The installation could not be stopped. It may already have finished.'); }
  }, [active, api, job, onHint]);
  const resolveCloud = (choice: 'keep-local' | 'use-cloud') => {
    if (job) void run(() => api.resolveCloud(job.id, choice), 'Could not apply that choice. Try again.');
  };
  const press = () => {
    if (preparing || active) return;
    if (!job) {
      void run(() => heroicInstalled ? api.adopt(appName) : api.start(appName), 'The installation could not start. Check your Epic connection and game folder.');
    } else if (job.state === 'recovery-needed') {
      void run(() => api.repair(job.id), 'The game could not be repaired. Try again.');
    } else if (job.state === 'ready') {
      onHint(null);
      void Promise.resolve(onLaunch?.({ ...(launchEntry), installed: { appId: appName, name: entry.name, installDir: job.installDir, store: 'epic' } } as LibraryGame))
        .then(result => { if (result && !result.ok) onHint(launchFailureHint(result)); }, () => onHint(launchFailureHint({ ok: false })));
    } else {
      void run(() => api.retry(job.id), 'The installation could not start. Check your Epic connection and game folder.');
    }
  };
  const choosing = job?.state === 'ready' && job.cloud === 'remote-newer';
  const label = !job ? (heroicInstalled ? 'Manage with Loadkit' : 'Install with Loadkit')
    : job.state === 'adopting' ? 'Taking over…' : job.state === 'verifying' ? 'Checking files…'
      : active ? `Installing${job.progress ? ` ${job.progress.percent}%` : '…'}`
        : job.state === 'recovery-needed' ? 'Repair' : job.state === 'ready' ? 'Play'
          : 'Retry installation';
  const text = !job ? (heroicInstalled ? EPIC_ADOPT_NOTE : undefined)
    : choosing ? epicCloudNote(job.origin === 'adopted')
      : job.state === 'ready' ? undefined : EPIC_STATUS[job.state];
  const play = job?.state === 'ready' && !choosing;
  useEffect(() => { onChoosing?.(choosing); return () => onChoosing?.(false); }, [choosing, onChoosing]);
  // When the choice appears, Play (this one or the screen's) unmounts: hand the controller to "Use cloud save"
  // unless focus is already somewhere else that still exists.
  const wasChoosing = useRef(false);
  useEffect(() => {
    if (choosing && !wasChoosing.current) {
      const current = getCurrentFocusKey();
      if (!current || current === 'game-details::play' || current === 'game-details::install' || !doesFocusableExist(current))
        setFocus('game-details::install');
    }
    wasChoosing.current = choosing;
  }, [choosing]);
  return <div className="mt-3">
    <div className="flex flex-wrap gap-2">
      {choosing ? <>
        <InstallActionButton focusKey="game-details::install" label="Use cloud save" disabled={preparing} onPress={() => resolveCloud('use-cloud')} />
        <InstallActionButton focusKey="game-details::keep-save" label={job.origin === 'adopted' ? 'Keep my Heroic save' : "Keep this device's save"} primary={false} disabled={preparing} onPress={() => resolveCloud('keep-local')} />
      </> : play && !showPlay ? null
        : <InstallActionButton focusKey="game-details::install" label={label} onPress={press} busy={preparing || active} disabled={preparing || active} />}
      {active && job.state !== 'adopting' && <CancelInstallButton onPress={cancel} />}
      {/* Damaged or mismatched files fail the same way on every Retry: Repair is always one press away. */}
      {job && (job.state === 'failed' || job.state === 'interrupted') && <InstallActionButton focusKey="game-details::repair" primary={false}
        label="Repair" disabled={preparing} busy={preparing} onPress={() => void run(() => api.repair(job.id), 'The game could not be repaired. Try again.')} />}
      {play && job.updateAvailable && <InstallActionButton focusKey="game-details::update" primary={false} disabled={preparing}
        label={`Update to ${job.updateAvailable}`} onPress={() => void run(() => api.update(job.id), 'The update could not start. Try again.')} />}
    </div>
    {job ? <InstallStatus job={job} name={entry.name} text={text} /> : text ? <p role="status" className="mt-2 text-muted">{text}</p> : null}
    {play && job.origin === 'adopted' && <p className="mt-1 text-muted">Also in Heroic — update this game from Loadkit only. Don't uninstall it from Heroic — that deletes the game files Loadkit uses.</p>}
  </div>;
}

/** Owned titles keep recipe and benchmark actions inert until an installation is verified. */
function OwnedGameDetails({ entry, onBack, onLaunch }: { entry: OwnedLibraryGame; onBack: () => void; onLaunch?: (entry: LibraryGame) => Promise<LaunchOutcome> | void }) {
  const store = entry.owned.store ?? 'steam';
  const storeName = store === 'gog' ? 'GOG' : store === 'epic' ? 'Epic' : 'Steam';
  const platform = useAtomValue(platformAtom);
  const [tab, setTab] = useState('fixes');
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const install = async () => {
    if (busy || store !== 'steam') return;
    setBusy(true);
    try {
      const result = await window.loadkit.steam.install(entry.owned.appId);
      if (live.current) setHint(result.ok ? 'Continue installation in Steam, then reopen Games to scan your library.' : result.reason ?? 'Steam is needed to install this game.');
    } catch { if (live.current) setHint('Could not open Steam. Check that Steam is installed and try again.'); }
    finally { if (live.current) setBusy(false); }
  };
  const { ref, focusKey } = useFocusable({ focusKey: 'game-details-root', trackChildren: true, forceFocus: true });
  const { ref: backRef, focused: backFocused } = useFocusable({ focusKey: 'game-details::back', onEnterPress: onBack });
  const uninstalledRecipeCount = entry.applicableRecipes.length;
  const uninstalledFixesLabel = uninstalledRecipeCount > 0 ? `Fixes & mods · ${uninstalledRecipeCount}` : 'Fixes & mods';
  const platforms = entry.storeMetadata?.platforms ?? [];
  const canInstallGog = store === 'gog' && ((platform.os === 'macos' && platforms.includes('macos'))
    || (platform.os === 'linux' && platforms.includes('windows')));
  // Without the managed Epic API (an older preload) fall back to the Heroic hint below.
  const canInstallEpic = store === 'epic' && platform.os === 'linux' && !!window.loadkit?.epicInstall;
  useEffect(() => { setFocus(store === 'steam' || canInstallGog || canInstallEpic ? 'game-details::install' : 'game-details::back'); }, [canInstallGog, canInstallEpic, store]);
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="w-full">
        <GameHero name={entry.owned.name}
          art={gameArt(entry)}
          top={<button ref={backRef} data-focusable="true" onClick={onBack}
            className={`focus-ring rounded-sm2 border border-line px-3 py-2 text-muted ${backFocused ? 'is-focused' : ''}`}>Back</button>}>
          <p className="mt-1 text-[0.85em] text-muted">Native versions: {entry.storeMetadata?.platforms?.map(os => ({ macos: 'Mac', windows: 'Windows', linux: 'Linux' })[os]).join(', ') || (entry.storeMetadata?.platforms ? 'None listed' : 'Unknown')}. Compatibility on this machine is not yet verified.</p>
          <p className="mt-1 text-muted">{storeName} · {hasSavedOwnership(entry.owned) ? 'Saved ownership' : 'Owned'} · Not installed</p>
          {hasSavedOwnership(entry.owned) && <p role="status" className="mt-2 text-muted">
            Showing saved ownership. Last successful refresh: {ownershipCheckedAt(entry.owned)}.
            {(entry.owned.status === 'unavailable' || entry.owned.status === 'error' || entry.owned.status === 'expired' || entry.owned.source === 'unavailable') ? ` ${storeName} library is currently unavailable.` : ' Ownership has not been checked again.'}
            {` Refresh your ${storeName} connection in Account to check again.`}
          </p>}
          {store === 'steam' ? <SteamInstallButton busy={busy} install={install} />
            : canInstallGog ? <GogInstallControls entry={entry} onLaunch={onLaunch} onHint={setHint} />
              : canInstallEpic ? <EpicInstallControls entry={entry.owned} launchEntry={entry} heroicInstalled={false} onLaunch={onLaunch} onHint={setHint} />
              : <p className="mt-3 text-muted">{store === 'epic' ? 'Install this game with Heroic, then refresh Games to detect it.'
                : platform.os === 'macos' ? 'This GOG copy has no native Mac build listed, so Loadkit cannot install it on this Mac yet.'
                  : platform.os === 'linux' ? 'This GOG copy has no Windows build listed, so Loadkit cannot install it with the managed Proton runner.'
                    : 'Managed GOG installation currently supports Apple Silicon Mac and x64 Linux.'} Compatibility for this copy has not been checked on your machine.</p>}
          {hint && <p role="status" className="mt-2 text-muted">{hint}</p>}
        </GameHero>

        <div className="mx-auto w-full max-w-[52rem] px-5 pb-5">
        {platform.os === 'macos' ? <AppleSilicon records={entry.game?.appleSilicon} store={store} recipes={entry.game?.recipes} /> : null}
        <TabStrip tabs={entry.game ? [{ id: 'fixes', label: uninstalledFixesLabel }, { id: 'guides', label: 'Guides' }] : [{ id: 'fixes', label: uninstalledFixesLabel }]}
          active={tab} focusKeyPrefix="game-details::tab" onSelect={setTab} />
        {tab === 'guides' && entry.game ? <Guides embedded gameSlug={entry.game.id} load={loadGuides}
          backLabel={`Back to ${entry.owned.name}`} onBack={() => { setTab('fixes'); setFocus('game-details::tab::guides'); }} /> : (
          <section className="mt-5">
            <ReadOnlyCatalogDetails catalog={entry.game?.readOnlyCatalog} status={entry.catalogStatus} />
            {!entry.game?.readOnlyCatalog && entry.catalogStatus?.source !== 'unavailable' && <p className="text-muted">Install this game to apply fixes, patches or mods and run benchmarks.</p>}
            {!entry.game && catalogSettled(entry.catalogStatus) && <p className="mt-3 text-muted">No curated content for this game yet.</p>}
            {entry.game && !entry.game.readOnlyCatalog && catalogSettled(entry.catalogStatus) && entry.applicableRecipes.length === 0 && <p className="mt-3 text-muted">Loadkit has no fixes, patches or mods for {entry.owned.name} yet.</p>}
            <ul className="mt-3 space-y-2">{entry.applicableRecipes.map((recipe) => <li key={recipe.id} className="rounded-sm2 border border-line p-3">
              <div className="font-semibold text-fg">{recipe.title} <Badge>{recipe.category}</Badge>{recipe.riskClass === 'drm-adjacent' && <Badge tone="warn">DRM</Badge>}</div>
              {recipe.problem && <p className="mt-1 text-muted">{recipe.problem}</p>}
            </li>)}</ul>
          </section>
        )}
        </div>
      </div>
    </FocusProvider>
  );
}

/** Empty-state lines ("no fixes yet") are only an answer once a signed catalog has loaded: not when it
 *  is unavailable, and not while only the bundled seed is present (first run, before the download). */
const catalogSettled = (status?: { source: string } | null) => status?.source !== 'unavailable' && status?.source !== 'bundled-seed';

export function GameDetails(props: {
  entry: GameLibraryEntry; onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  onBack: () => void; onLaunch?: (entry: LibraryGame) => Promise<LaunchOutcome> | void; mode?: 'desktop' | 'big-picture';
}) {
  const [updated, setUpdated] = useState<{ source: GameLibraryEntry; entry: GameLibraryEntry } | null>(null);
  const entry = updated?.source === props.entry ? updated.entry : withoutCatalogGuidance(props.entry, true);
  useEffect(() => {
    let active = true;
    let revision = 0;
    const identity = props.entry.installed ?? props.entry.owned!;
    const read = () => {
      const request = ++revision;
      setUpdated(previous => ({ source: props.entry, entry: withoutCatalogGuidance(previous?.source === props.entry ? previous.entry : props.entry, true) }));
      void Promise.resolve().then(() => window.loadkit.getGameLibrary()).then(rows => {
        if (!active || request !== revision) return;
        const match = rows.find(row => {
          const id = row.installed ?? row.owned!;
          return (id.store ?? 'steam') === (identity.store ?? 'steam') && id.appId === identity.appId;
        });
        setUpdated({ source: props.entry, entry: match ?? withoutCatalogGuidance(props.entry) });
      }).catch(() => {
        if (active && request === revision) setUpdated(previous => ({ source: props.entry, entry: withoutCatalogGuidance(previous?.source === props.entry ? previous.entry : props.entry) }));
      });
    };
    const stop = window.loadkit.onGameCatalogChanged?.(read);
    if (isSignedCatalogRow(props.entry)) read();
    return () => { active = false; revision++; stop?.(); };
  }, [props.entry]);
  return isInstalledLibraryGame(entry)
    ? <InstalledGameDetails {...props} entry={entry} />
    : <OwnedGameDetails entry={entry} onBack={props.onBack} onLaunch={props.onLaunch} />;
}
