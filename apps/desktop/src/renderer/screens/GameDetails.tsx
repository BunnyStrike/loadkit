import { isSignedCatalogRow, withoutCatalogGuidance } from '../lib/unavailable-catalog';
import { RecipeRecovery } from '../components/RecipeRecovery';
import { TrustBadge } from '../components/RecipeTrust';
import { RecoveryNote } from '../components/game-details/RecoveryNote';
import { managedModsSeam } from '../components/game-details/ManagedModsSeam';
import { ModDetails } from './ModDetails';
import { MODS_GAME_KEY, useMods } from '../lib/useMods';
import { isModEntry } from '../lib/modTile';
import { modLibraryEntry } from '@shared/mod-entry';
import { ReadOnlyCatalogDetails } from '../components/ReadOnlyCatalog';
import { BattleNetLauncher } from '../components/BattleNetLauncher';
import { AppleSilicon } from '../components/AppleSilicon';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusable, setFocus, getCurrentFocusKey, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import type { LibraryGame, GameLibraryEntry, OwnedLibraryGame, RecipeApplyStatus, RecipeEntry } from '@shared/types';
import { KNOWN_RECIPE_CATEGORIES, isInstalledLibraryGame, libraryGameKey } from '@shared/types';
import { TIP_PANEL_TITLE } from '@shared/submission';
import { FocusProvider } from '../lib/FocusProvider';
import { useAtomValue, useSetAtom } from 'jotai';
import { pressPlayAtom } from '../lib/pressPlay';
import { platformAtom } from '../input/inputMode';
import type { BenchmarkTarget } from '@shared/bench-types';
import type { ReactNode } from 'react';
import { Benchmark, BenchmarkAffordance } from './Benchmark';
import { hasSavedOwnership, isSyncedOwnership, ownershipCheckedAt } from '../lib/steamOwnership';
import { GameHero } from '../components/GameHero';
import { gameArt } from '../lib/gameDisplay';
import { RigReadout } from '../components/RigReadout';
import { TipPanel } from './TipPanel';
import { FocusButton } from '../components/FocusButton';
import { PinButton } from '../components/PinButton';
import { ownedPlaytime } from '../lib/playtime';
import { seenFixes } from '../lib/seenFixes';
import { Guides } from './Guides';
import { readAutoApply, setAutoApply } from '../lib/prelaunch';
import type { ManagedGameInstall } from '@shared/game-install';
import { useLaunchSummary } from '../lib/useLaunchSummary';
import { launchFailureHint, switchingHint, useLaunchHint, type LaunchOutcome } from '../lib/useLaunchHint';

const loadGuides = () => window.loadkit.getGuides();

import { Badge, FixesTab, recipeRowFocusKey, sectionFor, type RecipeCtx } from '../components/game-details/FixesTab';
import { OverviewTab } from '../components/game-details/OverviewTab';
import { SettingsTab } from '../components/game-details/SettingsTab';
import { GameTabs, gameTabFocusKey, type GameTabDef, type GameTabId } from '../components/GameTabs';

export type { RecipeCtx };
export { recipeRowFocusKey };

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
  return (
    <FocusButton focusKey="game-details::play" variant="primary" onPress={onPress} className="gap-2">
      <svg aria-hidden width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor">
        <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
      </svg>
      Play
    </FocusButton>
  );
}

/** "Running with <build> · N fixes on": opens the Settings tab. Its own component so nothing is
 *  registered with Norigin unless it actually renders (no node-less focusable). */
function RunningWithButton({ label, onPress }: { label: string; onPress: () => void }) {
  return <FocusButton focusKey="game-details::running-with" variant="secondary" onPress={onPress}>Running with {label}</FocusButton>;
}

/** What the mods feature plugs into a game's page. Without one, the Mods tab and the Overview card
 *  stay hidden. Half-Life gets a default one (`managedModsSeam`) for the mods in the signed catalog. */
export interface GameModsSeam {
  /** How many mods the game has. The Mods tab shows only when this is above zero. */
  count: number;
  /** The Mods tab's panel. It also gets the catalog's `mod`-category recipes for this game (taken out of
   *  Fixes while a seam is present), plus what it needs to show and open them like Fixes does. */
  renderTab: (args: {
    modRecipes: RecipeEntry[];
    recipeCtx: RecipeCtx;
    status: Record<string, RecipeApplyStatus>;
    onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  }) => ReactNode;
  /** Recipe ids to hide everywhere on this page, e.g. the old recipe of a mod Loadkit now manages itself. */
  excludeRecipeIds?: string[];
  /** The "Mods for this game" card on Overview. `seeMods` switches to the Mods tab. */
  renderOverviewCard?: (seeMods: () => void) => ReactNode;
}

function AutoFixesButton({ enabled, onChange }: { enabled: boolean; onChange: (next: boolean) => void }) {
  return (
    <FocusButton focusKey="game-details::automatic-fixes" variant="secondary" pressed={enabled} onPress={() => onChange(!enabled)}>
      Automatic fixes: {enabled ? 'On' : 'Off'}
    </FocusButton>
  );
}

function InstalledGameDetails({ entry, onOpenRecipe, onBack, onLaunch, mode = 'desktop', tab: initialTab, mods }: {
  entry: LibraryGame;
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  onBack: () => void;
  onLaunch?: (entry: LibraryGame) => Promise<LaunchOutcome> | void;
  // Which presentation Loadkit is currently running in - forwarded to TipPanel so its send form
  // (this task) and the later big-picture QR handoff (Task 11) render the right branch. Optional
  // and defaulting to 'desktop' so every EXISTING caller/test (none of which pass this) keeps
  // working unchanged.
  mode?: 'desktop' | 'big-picture';
  /** Deep link: which tab to open on. A page visit always starts on Overview otherwise. */
  tab?: GameTabId;
  mods?: GameModsSeam;
}) {
  const { installed, game } = entry;
  // Which panel is showing. Per page visit, never saved: opening a game starts on Overview
  // unless a deep link names a tab.
  const [tab, setTab] = useState<GameTabId>(initialTab ?? 'overview');
  /** Set by "Running with": LaunchSettings focuses its first control once loaded, then clears it.
   *  Any tab change clears it too, so a panel that never loaded can't steal focus later. */
  const [focusLaunchControl, setFocusLaunchControl] = useState(false);
  const [benchTarget, setBenchTarget] = useState<BenchmarkTarget | null>(null);
  const os = useAtomValue(platformAtom).os;
  const [epicHint, setEpicHint] = useState<string | null>(null);
  const [epicChoosing, setEpicChoosing] = useState(false);
  const openPressPlay = useSetAtom(pressPlayAtom);
  const hasLaunch = installed.store === 'gog' || installed.store === 'epic';
  const playtime = ownedPlaytime(entry.owned);
  const hasModsTab = !!mods && mods.count > 0;
  // With a Mods tab, `mod`-category recipes move there; without one they stay in Fixes exactly as before.
  const excluded = new Set(mods?.excludeRecipeIds ?? []);
  const recipes = entry.applicableRecipes.filter((r) => !excluded.has(r.id));
  const modRecipes = hasModsTab ? recipes.filter((r) => sectionFor(r.category) === 'mods') : [];
  const fixRecipes = hasModsTab ? recipes.filter((r) => sectionFor(r.category) !== 'mods') : recipes;
  const recipeCount = fixRecipes.length;
  // A tab with nothing in it is not shown. Overview is always there; Settings needs launch settings (GOG/Epic); Fixes needs
  // fixes (or read-only guidance to show; catalog status notes then sit on Overview); Benchmark and Guides need a catalog match.
  const hasFixesTab = fixRecipes.length > 0 || (game?.readOnlyCatalog?.recipes.length ?? 0) > 0;
  const emptyMessage = recipes.length === 0 && !hasModsTab && !game?.readOnlyCatalog && catalogSettled(entry.catalogStatus)
    ? `Loadkit has no fixes, patches or mods for ${installed.name} yet.` : undefined;
  const tabs: GameTabDef[] = [
    { id: 'overview', label: 'Overview' },
    ...(hasFixesTab ? [{ id: 'fixes' as const, label: 'Fixes', count: recipeCount }] : []),
    ...(hasModsTab ? [{ id: 'mods' as const, label: 'Mods', count: mods.count }] : []),
    ...(game ? [{ id: 'benchmark' as const, label: 'Benchmark' }, { id: 'guides' as const, label: 'Guides' }] : []),
    ...(hasLaunch ? [{ id: 'settings' as const, label: 'Settings' }] : []),
  ];
  const showing: GameTabId = tabs.some((t) => t.id === tab) ? tab : 'overview';
  // Switch panels and keep the controller on the tab row: whatever was focused in the old panel
  // is about to unmount.
  const selectTab = useCallback((id: GameTabId) => {
    setFocusLaunchControl(false);
    setTab(id);
    setFocus(gameTabFocusKey(id));
  }, []);
  // Re-read the build whenever the visible tab changes, so a pick made in Launch shows in the hero.
  const summary = useLaunchSummary(entry, showing);
  const ctx: RecipeCtx = {
    installDir: installed.installDir,
    // The SAME `store:appId` composite the tile and the apply journal already use — not a third
    // identity scheme.
    gameKey: `${installed.store}:${installed.appId}`,
  };


  // Applied state per recipe, read from the apply journal. Best-effort: a failed read leaves the
  // badge off rather than blanking the screen — the list of what's available is useful even
  // when we cannot say what has been applied.
  const [status, setStatus] = useState<Record<string, RecipeApplyStatus>>({});
  const fixesOn = fixRecipes.filter((r) => status[r.id]?.applied).length;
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
  // The tip form (LOAD user-submissions Task 10). Local open-state, not a new App-level route:
  // TipPanel is self-contained (its own Cancel/Done close it) and swaps in for this screen's own
  // content, the same way RecipeView swaps in as a full route from Games.tsx.
  //
  // Rendered unconditionally below, regardless of recipe count. Games.tsx's `GameTile.openDetails`
  // no longer returns early at zero recipes (that dead-affordance fix already landed in
  // 7732c6c5, "patches & mods S2") - this button is the reason a zero-recipe game's Details
  // screen is worth opening at all now.
  const [tipOpen, setTipOpen] = useState(false);

  // A REGISTERED root, like every other screen. Until 2026-09-07 this screen's FocusProvider
  // named a key ("game-details") nothing had registered, and nothing was focused on mount: the
  // tile that was pressed had unmounted, Norigin held a key with no owner, every D-pad press was
  // aborted, and the safety net's forced-focus fallback found no container to land on. Measured
  // on the Steam Machine with the Dead Space 2 details page open (0.1.25 nav trail: 13
  // recoveries via SN:ROOT, all no-ops). `forceFocus` is what gives that fallback a target.
  const { ref: rootRef, focusKey: rootKey } = useFocusable({
    focusKey: 'game-details-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  // Mount focus targets a LEAF the user can act on: on a deep-linked Fixes tab the first fix,
  // otherwise Play, else Back. Same reasoning as Library.tsx: a container only delegates if a
  // child is registered at that instant, so aim at the child.
  const firstRecipe = fixRecipes.find((r) => sectionFor(r.category) === 'fixes') ?? fixRecipes.find((r) => sectionFor(r.category) === 'mods');
  const initialFocusKey = showing === 'fixes' && firstRecipe ? recipeRowFocusKey(firstRecipe.id)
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
            <FocusButton focusKey="game-details::back" variant="ghost" onPress={onBack}>Back</FocusButton>
          )}>
          <div className="mt-1 text-[0.8em] text-muted">{installed.store === 'battlenet' ? 'Battle.net · Choose Play in the launcher; sign-in or updates may be required.' : installed.store}{playtime ? ` · ${playtime} played` : ''}</div>
          {/* The install path is shown because every fix on this screen applies THERE, and a
              user with two copies (or a game on an SD card) has no other way to tell which
              one they are about to change. */}
          <div className="mt-0.5 break-all font-mono text-[0.72em] text-muted-2">{installed.installDir}</div>
          <div className="mt-4 flex items-center gap-2">
            {installed.store === 'battlenet' ? <BattleNetLauncher /> : onLaunch && !epicChoosing ? <PlayButton onPress={launch} /> : null}
            {summary ? <RunningWithButton
              label={fixesOn > 0 ? `${summary.runnerLabel} · ${fixesOn} ${fixesOn === 1 ? 'fix' : 'fixes'} on` : summary.runnerLabel}
              onPress={() => {
                setTab('settings');
                // The tab holds focus while the panel loads (and if it fails to); the panel then
                // moves it to its first control (spec §4).
                setFocus(gameTabFocusKey('settings'));
                setFocusLaunchControl(true);
              }} /> : null}
            {fixRecipes.length > 0 ? <AutoFixesButton enabled={automaticFixes} onChange={changeAutomaticFixes} /> : null}
            {/* Rendered regardless of recipe count - see the note above `tipOpen`. */}
            <FocusButton focusKey="game-details::tip" variant="secondary" testId="game-details-tip" onPress={() => setTipOpen(true)}>
              {TIP_PANEL_TITLE}
            </FocusButton>
            <PinButton gameKey={libraryGameKey(entry)} />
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

        <div className={`mx-auto w-full px-5 pb-5 ${game ? 'max-w-[72rem]' : 'max-w-[52rem]'}`}>
        <GameTabs tabs={tabs} active={showing} onChange={selectTab} />

        {showing === 'overview' ? (
          <OverviewTab
            deviceNotes={os === 'macos' ? <AppleSilicon records={entry.game?.appleSilicon} store={installed.store} recipes={entry.game?.recipes} /> : null}
            rigReadout={game ? (
              /* Press Play: one press to the confirm sheet, which then runs and reports back. */
              <RigReadout gameSlug={game.id} onRunBenchmark={os === 'macos' ? undefined
                : () => openPressPlay({ kind: 'sheet', gameSlug: game.id, gameName: installed.name })} />
            ) : null}
            fixesApplied={fixesOn} fixesAvailable={recipeCount}
            onSeeFixes={hasFixesTab ? () => selectTab('fixes') : undefined}
            emptyMessage={emptyMessage}
            recoveryNote={hasFixesTab && installed.store !== 'manual'
              ? <RecoveryNote key={ctx.gameKey} gameKey={ctx.gameKey} onSee={() => selectTab('fixes')} /> : null}
            catalogNotes={hasFixesTab ? null : (
              <>
                <ReadOnlyCatalogDetails catalog={game?.readOnlyCatalog} status={entry.catalogStatus} />
                {installed.store !== 'manual' && <RecipeRecovery key={ctx.gameKey} gameKey={ctx.gameKey} />}
              </>
            )}
            modsCard={hasModsTab ? mods.renderOverviewCard?.(() => selectTab('mods')) : null} />
        ) : null}

        {showing === 'fixes' ? (
          <FixesTab entry={entry} recipes={fixRecipes} ctx={ctx} onOpenRecipe={onOpenRecipe} status={status} emptyMessage={emptyMessage} />
        ) : null}

        {showing === 'mods' && hasModsTab ? mods.renderTab({ modRecipes, recipeCtx: ctx, status, onOpenRecipe }) : null}

        {showing === 'guides' && game ? (
          <Guides embedded gameSlug={game.id} load={loadGuides}
            backLabel={`Back to ${installed.name}`} onBack={() => {
              setTab('overview');
              setFocus(gameTabFocusKey('guides'));
              rootRef.current?.scrollIntoView?.({ block: 'start' });
            }} />
        ) : null}

        {/* `game` is non-null whenever this tab is reachable — the tabs array is built from it.
            Benchmarking an INSTALLED game is what this affordance is for; it has until now only
            been reachable from the catalog page, which cannot know whether you own the game. */}
        {showing === 'benchmark' && game ? (
          benchTarget ? (
            <Benchmark target={benchTarget} gameName={installed.name}
              onBack={() => setBenchTarget(null)} />
          ) : (
            <div className="mt-5">
              <BenchmarkAffordance gameSlug={game.id} os={os} onStart={setBenchTarget} />
            </div>
          )
        ) : null}

        {showing === 'settings' && hasLaunch ? (
          <SettingsTab key={ctx.gameKey}
            launch={{
              store: installed.store as 'gog' | 'epic', gameId: installed.appId, installDir: installed.installDir,
              focusFirstControlFrom: focusLaunchControl ? gameTabFocusKey('settings') : undefined,
              onFocusedFirstControl: () => setFocusLaunchControl(false),
            }} />
        ) : null}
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
  return <FocusButton focusKey="game-details::cancel-install" variant="ghost" onPress={onPress}>Cancel installation</FocusButton>;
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
  const [tab, setTab] = useState<GameTabId>('fixes');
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
  const uninstalledRecipeCount = entry.applicableRecipes.length;
  const playtime = ownedPlaytime(entry.owned);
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
          top={<FocusButton focusKey="game-details::back" variant="ghost" onPress={onBack}>Back</FocusButton>}>
          <p className="mt-1 text-[0.85em] text-muted">Native versions: {entry.storeMetadata?.platforms?.map(os => ({ macos: 'Mac', windows: 'Windows', linux: 'Linux' })[os]).join(', ') || (entry.storeMetadata?.platforms ? 'None listed' : 'Unknown')}. Compatibility on this machine is not yet verified.</p>
          <p className="mt-1 text-muted">{storeName} · {hasSavedOwnership(entry.owned) ? 'Saved ownership' : 'Owned'} · Not installed{playtime ? ` · ${playtime} played` : ''}</p>
          {hasSavedOwnership(entry.owned) && isSyncedOwnership(entry.owned) && <p role="status" className="mt-2 text-muted">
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
          <div className="mt-3 flex items-center gap-2"><PinButton gameKey={libraryGameKey(entry)} /></div>
        </GameHero>

        <div className="mx-auto w-full max-w-[52rem] px-5 pb-5">
        {platform.os === 'macos' ? <AppleSilicon records={entry.game?.appleSilicon} store={store} recipes={entry.game?.recipes} /> : null}
        <GameTabs tabs={entry.game ? [{ id: 'fixes', label: 'Fixes', count: uninstalledRecipeCount }, { id: 'guides', label: 'Guides' }] : [{ id: 'fixes', label: 'Fixes', count: uninstalledRecipeCount }]}
          active={tab} onChange={(id) => { setTab(id); setFocus(gameTabFocusKey(id)); }} />
        {tab === 'guides' && entry.game ? <Guides embedded gameSlug={entry.game.id} load={loadGuides}
          backLabel={`Back to ${entry.owned.name}`} onBack={() => { setTab('fixes'); setFocus(gameTabFocusKey('guides')); }} /> : (
          <section className="mt-5">
            <ReadOnlyCatalogDetails catalog={entry.game?.readOnlyCatalog} status={entry.catalogStatus} />
            {!entry.game?.readOnlyCatalog && entry.catalogStatus?.source !== 'unavailable' && <p className="text-muted">Install this game to apply fixes, patches or mods and run benchmarks.</p>}
            {!entry.game && catalogSettled(entry.catalogStatus) && <p className="mt-3 text-muted">No curated content for this game yet.</p>}
            {entry.game && !entry.game.readOnlyCatalog && catalogSettled(entry.catalogStatus) && entry.applicableRecipes.length === 0 && <p className="mt-3 text-muted">Loadkit has no fixes, patches or mods for {entry.owned.name} yet.</p>}
            <ul className="mt-3 space-y-2">{entry.applicableRecipes.map((recipe) => <li key={recipe.id} className="rounded-sm2 border border-line p-3">
              <div className="font-semibold text-fg">{recipe.title} <TrustBadge recipe={recipe} /> <Badge>{recipe.category}</Badge>{recipe.riskClass === 'drm-adjacent' && <Badge tone="warn">DRM</Badge>}</div>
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
  /** Deep link: open on this tab instead of Overview. */
  tab?: GameTabId;
  /** The mods feature's hook into the page. Defaults to `managedModsSeam` (Half-Life's catalog of mods). */
  mods?: GameModsSeam;
  /** Open another entry's page: a mod from Half-Life's Mods tab. Back from there returns here, to the same tab. */
  onOpenGame?: (entry: GameLibraryEntry) => void;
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
    // A pushed test game (LOAD-181) can get a new build or track while its page is open.
    const stopLibrary = identity.appId.startsWith('pushed:') ? window.loadkit.onLibraryChanged?.(read) : undefined;
    return () => { active = false; revision++; stop?.(); stopLibrary?.(); };
  }, [props.entry]);
  // Showing the game's details is showing its fixes: they stop counting as new on the Games tile.
  const shownFixIds = useMemo(() => entry.applicableRecipes.map((r) => r.id), [entry.applicableRecipes]);
  const shownKey = libraryGameKey(entry);
  useEffect(() => { seenFixes.markSeen(shownKey, shownFixIds); }, [shownKey, shownFixIds]);
  // Half-Life's mods: read once for the page, shared by the Mods tab, its count and the Overview card.
  const isHalfLife = libraryGameKey(entry) === MODS_GAME_KEY;
  const mods = useMods(isHalfLife ? MODS_GAME_KEY : null);
  const { onOpenGame } = props;
  const openMod = useCallback((modId: string) => {
    if (!onOpenGame || !isInstalledLibraryGame(entry)) return;
    const views = mods.views.filter((view) => view.modId === modId);
    const view = views.find((v) => v.status === 'installed') ?? views[0];
    if (!view) return;
    // The page of a mod not in your library has no tile to open it from, so its entry is made here from what the Mods tab knows.
    onOpenGame(modLibraryEntry({
      modId, title: view.title, inLibrary: mods.libraryMods.includes(modId), installed: view.status === 'installed',
      catalogState: view.catalogState, ...(view.about ? { about: view.about } : {}),
    }, { installDir: entry.installed.installDir, art: gameArt(entry) }));
  }, [onOpenGame, entry, mods.views, mods.libraryMods]);
  if (isModEntry(entry)) return <ModDetails entry={entry} onBack={props.onBack} />;
  return isInstalledLibraryGame(entry)
    ? <InstalledGameDetails {...props} entry={entry} mods={props.mods ?? managedModsSeam(entry, mods.views, {
      libraryMods: mods.libraryMods, refresh: mods.refresh, onLibraryChanged: mods.refresh, onOpenMod: openMod, failed: mods.failed,
    })} />
    : <OwnedGameDetails entry={entry} onBack={props.onBack} onLaunch={props.onLaunch} />;
}
