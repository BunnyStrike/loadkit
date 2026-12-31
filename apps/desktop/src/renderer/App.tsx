import { initNavigation, isEditing } from './input/navigation';
import { isInstalledLibraryGame, libraryGameKey } from '@shared/types';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai';
import { wantsSteamKeyboard, watchTextFields } from './input/steamKeyboard';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type {
  AppEntry, DeveloperStatus, DiagnosticsSnapshot, GlyphFamily, InputModality, LibraryGame, GameLibraryEntry, PlatformInfo,
  RecipeEntry, Session, UpdateStatus,
} from '@shared/types';
import { loadCatalogOnce } from './catalog/load';
import {
  platformAtom, modalityAtom, displayModeAtom, manualModeAtom, sawNonGamepadInputAtom, applyDomAttrs,
  pointerIsDriving,
} from './input/inputMode';
import { expectsController, selectHintMessageKind } from './input/noControllerHint';
import { markHomeGamesStale } from './lib/useHomeGames';
import { backFromRecipe, originRoute, type GameOrigin } from './lib/gameOrigin';
import { sessionAtom } from './lib/session';
import { telemetryAtom } from './lib/telemetry';
import { presentationAtom } from './lib/presentation';
import { uiScale } from './lib/uiScale';
import { matchShortcut } from './lib/shortcuts';
import { LIBRARY_SEARCH_FOCUS_KEY, TOPBAR_SEARCH_FOCUS_KEY, TOPBAR_SETTINGS_FOCUS_KEY } from './lib/focusKeys';
import { nextTab, routeForTab } from './lib/tabs';
import { canSearch, onBackWithSearch } from './lib/searchKeys';
import { useInput } from './input/useInput';
import { navTrace, trailingThrottle } from './input/navTrace';
import { Library } from './screens/Library';
import { Detail } from './screens/Detail';
import { Settings } from './screens/Settings';
import type { SettingsSectionId } from './components/SettingsSectionNav';
import { Login } from './screens/Login';
import { Account } from './screens/Account';
import { Games } from './screens/Games';
import { RecipeView } from './screens/RecipeView';
import { GameDetails } from './screens/GameDetails';
import type { GameTabId } from './components/GameTabs';
import { PreLaunch } from './screens/PreLaunch';
import { UsageReport } from './screens/UsageReport';
import { runLaunchPolicy } from './lib/prelaunch';
import { MinecraftRoute } from './screens/Minecraft';
import { Guides } from './screens/Guides';
import { useFlag } from './lib/flags';
import { ButtonHintBar } from './components/ButtonHintBar';
import { hintsFor } from './lib/hintBar';
import { PressPlayLayer } from './components/PressPlayLayer';
import { NoControllerHint } from './components/NoControllerHint';
import { TopBar } from './components/TopBar';
import { Downloads } from './screens/Downloads';
import { useAppInstalls, useDownloadsActive } from './lib/downloads';
import { UpdatingOverlay } from './components/UpdatingOverlay';
import { SteamChangeNotice } from './components/SteamChangeNotice';
import { ModPlayNotice } from './components/ModPlayNotice';
import { pendingModPlayAtom, usePlayRequests } from './lib/modPlay';
import { isModEntry } from './lib/modTile';

initNavigation();

/**
 * Pure mapping from raw browser/platform state to the diagnostics snapshot's `input` block.
 * Exported (and kept separate from the writing effect below) so the three-way hint
 * classification is unit-testable without mounting the full App tree — see App.test.tsx.
 *
 * `hintKind` reuses `selectHintMessageKind` verbatim rather than re-deriving the unfocused/
 * noPad/silentPad/desktopLayout split, so the snapshot can never disagree with what
 * `NoControllerHint` actually showed the operator. It's `null` on a device class that doesn't
 * expect a controller (`expectsController` false) — the hint would never be shown there, so a
 * value would be noise.
 *
 * `readerStats` defaults to "nothing open, nothing emitted" (never selects `desktopLayout`) so
 * every existing caller/test that predates the main-process reader stats IPC keeps working
 * unchanged; the real value comes from `window.loadkit.getGamepadReaderStats()` (see the write()
 * effect below).
 *
 * `sawNonGamepadInputSinceLaunch` defaults to `false` for the same reason — an omitted value must
 * never accidentally select `desktopLayout`. See `selectHintMessageKind` in
 * `input/noControllerHint.ts` for why this condition exists at all: `readerStats` alone cannot
 * tell a genuinely broken session apart from a healthy one that simply hasn't been touched yet.
 */
export function computeInputDiagnostics(input: {
  platform: PlatformInfo;
  hasFocus: boolean;
  gamepads: { index: number; id: string; connected: boolean }[];
  modality: InputModality;
  readerStats?: { devices: number; intentsEmitted: number };
  sawNonGamepadInputSinceLaunch?: boolean;
  /** Any controller input has driven the UI (Chromium pad or evdev intent). Mirrors the banner's
   *  own show/hide gate (`shouldShowNoControllerHint`): once true the banner is gone, so
   *  `hintKind` is null — reporting the classifier without its gate is how 0.1.19's snapshot
   *  read `hintKind: noPad` beside 50 emitted intents and no banner on screen. */
  everInputSeen?: boolean;
}): DiagnosticsSnapshot['input'] {
  const {
    platform, hasFocus, gamepads, modality,
    readerStats = { devices: 0, intentsEmitted: 0 },
    sawNonGamepadInputSinceLaunch = false,
    everInputSeen = false,
  } = input;
  const hintKind = expectsController(platform) && !everInputSeen
    ? selectHintMessageKind({
        docFocused: hasFocus,
        connected: gamepads.length > 0,
        isGameMode: platform.isGameMode,
        readerDevicesOpen: readerStats.devices,
        readerIntentsEmitted: readerStats.intentsEmitted,
        sawNonGamepadInputSinceLaunch,
      })
    : null;
  return { modality, gamepads, hasFocus, padCount: gamepads.length, hintKind, everInputSeen };
}

/** What a launch request resolves to. `notice` is the one line a launch surface shows when the game
 *  launched but an automatic fix could not be applied. */
type LaunchResult = { ok: boolean; reason?: string; notice?: string };

type Route =
  | { name: 'library' }
  | { name: 'apps' }
  | { name: 'detail'; entry: AppEntry }
  | { name: 'settings'; section?: SettingsSectionId; nonce?: number }
  | { name: 'login' }
  | { name: 'account' }
  | { name: 'games' }
  // `fromGame` carries the game-details screen this recipe was opened from, so Back can return
  // there. Carried ON THE ROUTE rather than held in a ref: a ref would survive navigating away
  // and send Back to a stale screen.
  // `gameFrom` is that game-details screen's own origin, so backing out twice still ends where
  // the player started.
  | { name: 'recipe'; recipe: RecipeEntry; installDir: string; gameKey: string; fromGame?: LibraryGame; gameFrom?: GameOrigin; gameTab?: GameTabId; returnTo?: Route }
  // `from` says where Back returns to: Home's shelf and banner open and launch games too, not
  // only the Games tab. Absent means the Games tab, as before Home showed games.
  | { name: 'game-details'; entry: GameLibraryEntry; from?: GameOrigin; returnTo?: Route; tab?: GameTabId }
  | { name: 'pre-launch'; entry: LibraryGame; pending: RecipeEntry[]; notice?: string; from?: GameOrigin }
  | { name: 'guides' }
  | { name: 'minecraft' }
  // `from` is the route Back returns to (Downloads opens from a top-bar icon on any screen).
  | { name: 'downloads'; from?: Route };

export function App() {
  const shellRef = useRef<HTMLDivElement>(null);
  const [route, setRoute] = useState<Route>({ name: 'library' });
  // Route changes are trail entries (see navTrace.ts): a lost selector almost always straddles
  // one, and the trail is unreadable without knowing which screen each press landed on.
  useEffect(() => {
    navTrace.setRoute(route.name);
    // The developer agent reads the screen's name from here (main/developer/tools/agent-ui.ts).
    document.documentElement.dataset.loadkitRoute = route.name;
  }, [route.name]);
  const [entries, setEntries] = useState<AppEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState<string | undefined>(undefined);
  // Whether the entries on screen are live or the bundled offline list — Library says so.
  const [catalogSource, setCatalogSource] = useState<'live' | 'seed' | undefined>(undefined);
  const [query, setQuery] = useState('');
  const [gameQuery, setGameQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  // Mirrors for handlers that must not re-subscribe (useInput's effect, the window key listeners).
  const routeRef = useRef(route.name);
  const searchOpenRef = useRef(searchOpen);
  const activeQueryRef = useRef('');
  useLayoutEffect(() => {
    routeRef.current = route.name;
    searchOpenRef.current = searchOpen;
    activeQueryRef.current = route.name === 'games' ? gameQuery : query;
  });
  // Collapse the search whenever the route changes (adjust-state-during-render, not an effect).
  const [searchRoute, setSearchRoute] = useState(route.name);
  if (searchRoute !== route.name) { setSearchRoute(route.name); setSearchOpen(false); }
  const [family, setFamily] = useState<GlyphFamily>('generic');
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ kind: 'idle' });
  // Set the instant the user presses Restart to update (header or Settings). Drives the
  // full-screen updating overlay that stays up until the process exits — see UpdatingOverlay.
  const [installingVersion, setInstallingVersion] = useState<string | null>(null);
  const appInstalls = useAppInstalls();
  const downloadsActive = useDownloadsActive(updateStatus, appInstalls);
  const [platform, setPlatform] = useAtom(platformAtom);
  const [presentation, setPresentation] = useAtom(presentationAtom);
  const modality = useAtomValue(modalityAtom);
  const jotaiStore = useStore();
  const sawNonGamepadInput = useAtomValue(sawNonGamepadInputAtom);
  const mode = useAtomValue(displayModeAtom);
  const handheldRef = useRef(false);
  useLayoutEffect(() => { handheldRef.current = mode === 'handheld' || mode === 'tv'; });
  // Recorded in the diagnostics snapshot so a wrong resolved mode can be traced to an override.
  const manual = useAtomValue(manualModeAtom);
  const [session, setSession] = useAtom(sessionAtom);
  const sessionRevision = useRef(0);
  const acceptSession = useCallback((next: Session | null) => {
    sessionRevision.current += 1;
    setSession(next);
  }, [setSession]);
  // A Steam tile for a mod asks to play it: open the mod's own page, unless that page is already open (it then takes the request itself).
  usePlayRequests((entry) => setRoute((r) => (r.name === 'game-details' && libraryGameKey(r.entry) === libraryGameKey(entry) ? r : { name: 'game-details', entry })));
  const askToPlayMod = useSetAtom(pendingModPlayAtom);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recent, setRecent] = useState<{ slug: string; at: string }[]>([]);
  // Fail-closed default (decided: true, enabled: false) until loadTelemetryInto (main.tsx) seeds
  // this from main - so a slow or missing IPC never shows the first-run screen. Read above every
  // other hook and branched on only in the returned JSX below (never before the hooks), or a
  // build with the screen showing would call fewer hooks than one without it.
  const [telemetry, setTelemetry] = useAtom(telemetryAtom);

  // Home may not be on screen when a pushed test game arrives or goes: its next visit rescans.
  useEffect(() => window.loadkit?.onLibraryChanged?.(markHomeGamesStale), []);

  /** Actually start the game. The only place launchGame is called from the library path, so the
   *  tile keeps rendering its own inline failure hint from what this resolves. */
  const doLaunch = useCallback(async (entry: LibraryGame): Promise<LaunchResult> => {
    if (!isInstalledLibraryGame(entry) || isModEntry(entry)) return { ok: false }; // a mod is never started as a game
    if (!window.loadkit?.launchGame) return { ok: false };
    try {
      return await window.loadkit.launchGame(entry.installed);
    } catch {
      return { ok: false };
    }
  }, []);

  /** THE PRE-LAUNCH POLICY, deliberately in one place rather than duplicated at each call site.
   *
   *  Applies qualified standard-risk file fixes first, then shows the interstitial only for work
   *  that needs a person or could not be verified safely. Apply failures are notices and the game
   *  still launches. The interstitial is a courtesy with Play Anyway focused, never a gate.
   *
   *  Returns `{ok:true}` when it routes to the interstitial — nothing failed, so the tile must
   *  not show its "Couldn't launch" hint. `prompt: false` (Game Details) still auto-applies but
   *  launches instead of opening the interstitial. */
  // One launch request per game at a time. Auto-apply can take a while (it may download) and the
  // tile shows nothing while it runs, so a second press used to start a second apply and launch
  // the game twice. A press while one is in flight joins it and gets the same answer.
  const launchesInFlight = useRef(new Map<string, Promise<LaunchResult>>());
  const requestLaunch = useCallback((entry: GameLibraryEntry, from: GameOrigin = 'games',
    { prompt = true }: { prompt?: boolean } = {}): Promise<LaunchResult> => {
    if (!isInstalledLibraryGame(entry)) { setRoute({ name: 'game-details', entry, from }); return Promise.resolve({ ok: false }); }
    // A mod starts from its own page, through the same Play as everywhere else (setup, repair or "not supported" show there when needed).
    if (isModEntry(entry)) {
      askToPlayMod({ modId: entry.installed.appId, at: Date.now() });
      setRoute({ name: 'game-details', entry, from });
      return Promise.resolve({ ok: true });
    }
    const gameKey = `${entry.installed.store}:${entry.installed.appId}`;
    const running = launchesInFlight.current.get(gameKey);
    if (running) return running;
    const request = (async (): Promise<LaunchResult> => {
      const decision = await runLaunchPolicy(entry.applicableRecipes ?? [], {
        gameKey, installDir: entry.installed.installDir,
        status: window.loadkit.recipeApplyStatus,
        apply: window.loadkit.applyRecipe,
      }, () => doLaunch(entry)).catch(async () => ({ kind: 'launched' as const, launch: await doLaunch(entry), failures: [] }));
      if (decision.kind === 'prompt' && prompt) {
        setRoute({ name: 'pre-launch', entry, pending: decision.pending, from,
          notice: decision.failures.length > 0 ? 'A fix could not be applied - the game can still launch.' : undefined });
        return { ok: true };
      }
      const launched = decision.kind === 'launched' ? decision.launch : await doLaunch(entry);
      return decision.failures.length > 0 && launched.ok
        ? { ...launched, notice: 'A fix could not be applied - the game launched anyway.' }
        : launched;
    })().finally(() => { launchesInFlight.current.delete(gameKey); });
    launchesInFlight.current.set(gameKey, request);
    return request;
  }, [doLaunch, askToPlayMod]);

  const refreshLibrary = useCallback(() => {
    const revision = sessionRevision.current;
    window.loadkit.getLibrary().then((l) => {
      if (revision !== sessionRevision.current) return;
      setFavorites(l.favorites); setRecent(l.recent);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const revision = sessionRevision.current;
    let cancelled = false;
    window.loadkit.getSession().then((s) => {
      if (cancelled || revision !== sessionRevision.current) return;
      setSession(s);
      if (s) refreshLibrary();
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [setSession, refreshLibrary]);

  // Developer mode (Linux only) pushes its status; the top bar badge shows while access or DevTools is live.
  const developerApi = platform.os === 'linux' ? window.loadkit?.developer : undefined;
  const [developerStatus, setDeveloperStatus] = useState<DeveloperStatus | null>(null);
  useEffect(() => {
    if (!developerApi) return;
    return developerApi.onChanged(setDeveloperStatus);
  }, [developerApi]);
  // The developer agent's "open this screen" (main only sends it while Agent control is on).
  useEffect(() => developerApi?.onAgentNavigate?.((name) => {
    setRoute((r) => (r.name === name ? r : name === 'downloads' ? { name: 'downloads', from: r } : { name }));
  }), [developerApi]);

  useEffect(() => {
    // Register the subscription BEFORE firing the initial fetch, so no pushed update is lost
    // between invoke dispatch and promise resolution.
    const unsubscribe = window.loadkit.onUpdateStatus(setUpdateStatus);
    void window.loadkit.getUpdateStatus().then(setUpdateStatus).catch(() => {});
    return unsubscribe;
  }, []);

  const toggleFavorite = useCallback((slug: string, on: boolean) => {
    setFavorites((f) => (on ? [...new Set([...f, slug])] : f.filter((s) => s !== slug)));
    window.loadkit.toggleFavorite(slug, on).catch(() => {});
  }, []);

  const loadCatalog = useCallback(() => {
    loadCatalogOnce(() => window.loadkit.getCatalog()).then((r) => {
      setEntries(r.entries);
      setCatalogError(r.error);
      setCatalogSource(r.source);
      setLoaded(true);
    });
  }, []);

  // Clearing the previous verdict is the RETRY's job, not the load's: the user pressed a button
  // and has to see the stale error go away. On mount there is nothing to clear — `loaded` is
  // already false and `catalogError` already undefined — so the mount effect calls the bare
  // loadCatalog. Folding the two together meant the mount path opened with two redundant setState
  // calls inside an effect (react-hooks/set-state-in-effect) for no visible change.
  const refreshCatalog = useCallback(() => {
    setLoaded(false);
    setCatalogError(undefined);
    loadCatalog();
  }, [loadCatalog]);

  useEffect(() => { loadCatalog(); }, [loadCatalog]);
  useEffect(() => { window.loadkit.getPlatformInfo().then(setPlatform); }, [setPlatform]);
  useEffect(() => { window.loadkit.getPresentation().then(setPresentation); }, [setPresentation]);
  useEffect(() => {
    applyDomAttrs(document, modality, mode, pointerIsDriving({
      modality, sawNonGamepadInput, expectsController: expectsController(platform),
    }));
  }, [modality, mode, sawNonGamepadInput, platform]);
  // useLayoutEffect (not useEffect): the initial applyScale() must run BEFORE the browser
  // paints, or a 4K/TV panel flashes at scale=1 (tiny) for one frame and then snaps to ~2x.
  useLayoutEffect(() => {
    // Grows the whole shell to fill a real 4K/TV panel (uiScale). Measures the actual OS
    // window (window.innerWidth/innerHeight), which --ui-scale never affects — it's a custom
    // property, not a transform, so setting it on documentElement doesn't change what the
    // browser reports as the window viewport, and can't feed a resize -> rescale -> resize loop.
    let raf = 0;
    const applyScale = () => {
      raf = 0;
      const scale = uiScale(window.innerWidth, window.innerHeight, mode);
      // Guard before it reaches CSS: a non-finite scale would write "--ui-scale: NaN", and
      // every calc() in tokens.css that multiplies by it becomes invalid-at-computed-value-time
      // and collapses — ALL seven density tokens at once, not just this one. var(--ui-scale, 1)
      // would not help here; the fallback only applies when the property is missing, not when
      // it holds a bad value.
      if (!Number.isFinite(scale)) return;
      // On documentElement, NOT the shell: the density tokens in tokens.css are declared on
      // :root and read this with calc(). A custom property set on a descendant is invisible
      // to them, so setting it on the shell would silently leave every token unscaled.
      document.documentElement.style.setProperty('--ui-scale', String(scale));
    };
    applyScale();
    const onResize = () => {
      if (raf) return;
      raf = requestAnimationFrame(applyScale);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [mode]);

  // Write the diagnostics snapshot. This is the file that makes a remote diagnosis possible —
  // see DiagnosticsSnapshot in shared/types.ts for the two bugs that were undiagnosable without
  // it. It records what the RENDERER resolved (mode, ui-scale, viewport, gamepads), which is
  // exactly the half that cannot be inferred from outside the process.
  //
  // Re-written whenever those inputs change rather than on a timer: a snapshot is only useful if
  // it describes the app as it is now, and a timer would either lag reality or churn the disk.
  useEffect(() => {
    const write = () => {
      const api = window.loadkit?.writeDiagnosticsSnapshot;
      if (!api) return;
      const pads = typeof navigator?.getGamepads === 'function'
        ? [...navigator.getGamepads()].filter((p): p is Gamepad => !!p)
          .map((p) => ({ index: p.index, id: p.id, connected: p.connected }))
        : [];
      const scaleVar = getComputedStyle(document.documentElement)
        .getPropertyValue('--ui-scale').trim();
      const rootEl = document.querySelector('.app-root');
      // null (not 0) for "could not measure" — .app-root is now unconditionally width: 100%
      // (globals.css), so a genuine reading is always 1.0 by construction and 0 would be
      // indistinguishable from the one real failure this can still hit (missing element / a
      // zero-width window, both effectively impossible on the healthy path).
      const measuredFillRatio = rootEl && window.innerWidth > 0
        ? Number((rootEl.getBoundingClientRect().width / window.innerWidth).toFixed(3))
        : null;
      // The effect signal --ui-scale can't be: --ui-scale is the INTENT (a var App.tsx sets),
      // and it reads correctly even when tokens.css fails to consume it (e.g. a --ui-scale set
      // on the wrong element, or a mode with no token block). rootFontSize is downstream of the
      // actual token multiplication (html { font-size: var(--font-base) }), so it is the one
      // field that goes wrong exactly when the UI is actually unscaled: ~44px is healthy at
      // tv/4K, ~22px means the density tokens never got the scale.
      const rootFontSize = getComputedStyle(document.documentElement).fontSize;
      // Async (an IPC round-trip), unlike everything else gathered above — defaults to "nothing
      // open, nothing emitted" on failure or absence so a broken/missing reader never blocks the
      // rest of this snapshot from being written (same "observability must never break the app it
      // observes" contract as the outer .catch below).
      const readerStatsApi = window.loadkit?.getGamepadReaderStats;
      const readerStats = readerStatsApi
        ? readerStatsApi().catch(() => ({ devices: 0, eventsRead: 0, intentsEmitted: 0 }))
        : Promise.resolve({ devices: 0, eventsRead: 0, intentsEmitted: 0 });
      void readerStats.then((rs) => api({
        display: {
          mode,
          manualMode: manual,
          uiScale: Number(scaleVar) || uiScale(window.innerWidth, window.innerHeight, mode),
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          devicePixelRatio: window.devicePixelRatio,
          measuredFillRatio,
          rootFontSize,
        },
        input: computeInputDiagnostics({
          platform, hasFocus: document.hasFocus(), gamepads: pads, modality, readerStats: rs,
          sawNonGamepadInputSinceLaunch: sawNonGamepadInput,
          // useInput's dispatch is the single funnel for both pad sources, so "any intent ever
          // recorded" is exactly "any controller input ever drove the UI".
          everInputSeen: navTrace.focusState().intents > 0,
        }),
        nav: { focus: navTrace.focusState(), trail: navTrace.list() },
      })).catch(() => {
        // Observability must never break the app it observes.
      });
    };
    write();
    // Gamepad connect/disconnect changes the most interesting field here, so capture both.
    // `focus`/`blur` are just as load-bearing: `hasFocus` is read fresh on every write, and
    // without these listeners it would be captured once at startup and read the launch value
    // forever — precisely the failure that made the 2026-07-30 Steam Machine case undiagnosable
    // (the last snapshot on that device was written a second after launch and never updated).
    window.addEventListener('gamepadconnected', write);
    window.addEventListener('gamepaddisconnected', write);
    window.addEventListener('resize', write);
    window.addEventListener('focus', write);
    window.addEventListener('blur', write);
    // Every press and every settled `focusAfter` schedules ONE write per 750ms window (trailing,
    // so a held D-pad's repeats coalesce and the write lands after FOCUS_SETTLE_MS has filled in
    // the outcome). Without this the renderer's half of the snapshot froze at launch — 0.1.19's
    // file still said `hintKind: noPad` an hour into a session that had emitted 50 intents.
    const unsubTrace = navTrace.subscribe(trailingThrottle(write, 750));
    return () => {
      unsubTrace();
      window.removeEventListener('gamepadconnected', write);
      window.removeEventListener('gamepaddisconnected', write);
      window.removeEventListener('resize', write);
      window.removeEventListener('focus', write);
      window.removeEventListener('blur', write);
    };
  }, [mode, manual, modality, platform, sawNonGamepadInput]);
  useEffect(() => {
    // Global Back/Escape: pops detail/settings back to Library. Deliberately does NOT
    // filter isTrusted — this must catch both a real hardware Escape and InputBridge's
    // synthetic Escape (dispatched for the gamepad `back` intent), unlike the modality
    // listener in useInput which correctly ignores synthetic keydowns.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || isEditing(e.target)) return;
      if (onBackWithSearch({ searchOpen: searchOpenRef.current, query: activeQueryRef.current }) === 'close-search') {
        setSearchOpen(false);
        if (!handheldRef.current) setFocus(TOPBAR_SEARCH_FOCUS_KEY);
        return;
      }
      setRoute((r) => {
        // Preserve the originating game when leaving a recipe, then return to Games on
        // the next Back. Child panels consume Escape before it reaches this handler.
        if (r.name === 'recipe') return r.returnTo ?? backFromRecipe(r.fromGame, r.gameFrom, r.gameTab);
        if (r.name === 'game-details') return r.returnTo ?? originRoute(r.from);
        if (r.name === 'pre-launch') return originRoute(r.from);
        if (r.name === 'detail') return { name: 'apps' };
        if (r.name === 'downloads') return r.from ?? { name: 'library' };
        if (
          r.name === 'settings' || r.name === 'login' ||
          r.name === 'account' || r.name === 'games' || r.name === 'apps' || r.name === 'minecraft'
        ) {
          return { name: 'library' };
        }
        return r;
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  useEffect(() => {
    // Global desktop keyboard shortcuts (Ctrl/Cmd+F -> focus search). Kept as its OWN listener,
    // separate from the Escape effect above — Escape is couch-safe-open (both real hardware and
    // InputBridge's synthetic gamepad Escape must pop the route), while shortcuts are real-
    // keyboard-only (matchShortcut gates on isTrusted), so merging the two would either loosen
    // the shortcut gate or make Escape start ignoring the gamepad.
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const targetIsTextInput =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      const action = matchShortcut({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        isTrusted: e.isTrusted,
        targetIsTextInput,
      });
      if (!action) return;
      e.preventDefault();
      if (action.kind === 'focus-search') {
        // Route to library (no-op if already there), then preset the focus key unconditionally —
        // no need to special-case "SearchField hasn't mounted yet" here. Norigin's setFocus sets
        // its internal focusKey even for a not-yet-registered component (getNextFocusKey's
        // "security check" just echoes the target key back when it finds nothing registered), and
        // addFocusable's `focusOnPresetKey` check (on by default, per our init() call not opting
        // out) re-focuses that exact preset key the moment the component registers. So this works
        // identically whether we were already on library or just navigated there.
        // Leaving a non-searchable route would normally collapse the search (collapse-on-route-
        // change), so carry the open intent across by marking the target route as already seen.
        if (!canSearch(routeRef.current)) setSearchRoute('library');
        setRoute((r) => (canSearch(r.name) ? r : { name: 'library' }));
        setSearchOpen(true);
        setFocus(LIBRARY_SEARCH_FOCUS_KEY);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const onMenu = useCallback(
    () => setRoute((r) => (r.name === 'settings' ? { name: 'library' } : { name: 'settings' })),
    [],
  );
  // Renderer half of the minecraftTiles gate. Its main-process half decides whether the
  // loadkit:minecraft:* handlers exist at all, so this must agree or the screen 500s. Read
  // before useInput because the bumper handler below needs it (Minecraft is a tab stop only
  // when its button is actually in the top bar).
  const minecraftEnabled = useFlag('minecraftTiles');
  // Bumpers cycle the top bar's tabs (see lib/tabs.ts). Every tab route is field-less, so the
  // name alone is a complete Route; the cast narrows the string routeForTab returns.
  const signedIn = !!session;
  const onTab = useCallback((dir: -1 | 1) => setRoute((r) => {
    const tab = nextTab(r.name, dir, { minecraftEnabled });
    if (!tab) return r;
    return { name: routeForTab(tab, { signedIn }) } as Route;
  }), [minecraftEnabled, signedIn]);
  // Y: expand the top-bar search and land focus in it. The key is preset before the field
  // mounts; Norigin re-focuses a preset key when the component registers (see Ctrl+F above).
  const onSearch = useCallback(() => {
    // On the pre-launch sheet Y is "Details": hand it to the sheet as the same key its keyboard uses.
    if (routeRef.current === 'pre-launch') { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', bubbles: true })); return; }
    if (!canSearch(routeRef.current)) return;
    setSearchOpen(true);
    setFocus(LIBRARY_SEARCH_FOCUS_KEY);
    // The box may still have text, and so DOM focus, from last time: no focus event will ask for the keyboard then.
    if (wantsSteamKeyboard(document.activeElement, jotaiStore.get(modalityAtom))) void window.loadkit?.openSteamKeyboard?.();
  }, [jotaiStore]);
  useInput(setFamily, onMenu, onTab, onSearch);
  useEffect(() => watchTextFields(document, {
    modality: () => jotaiStore.get(modalityAtom),
    open: () => { void window.loadkit?.openSteamKeyboard?.(); },
  }), [jotaiStore]);

  return (
    <div ref={shellRef} className="app-root flex flex-col" style={{ padding: 'var(--overscan)' }}>
      {/* Over everything, from Restart-pressed until the process exits. Rendered before the
       *  telemetry gate so it wins even mid-first-run. */}
      {installingVersion && <UpdatingOverlay version={installingVersion} />}
      {/* Shown once, before Home, until the user answers — replaces TopBar AND the route area so
       *  nothing else is reachable (and nothing is sent) until the choice is made. Every hook
       *  above this point still runs on every render; only the JSX branches. */}
      {!telemetry.decided ? (
        <UsageReport onDecided={(enabled) => setTelemetry({ ...telemetry, decided: true, enabled })} />
      ) : (
        <>
          <TopBar
            route={route.name}
            // Library and Games use independent searches in the
            // header rather than between the nav and the first tile.
            search={route.name === 'library' || route.name === 'apps' ? { value: query, onChange: setQuery, open: searchOpen, onOpenChange: setSearchOpen } : route.name === 'games' ? { value: gameQuery, onChange: setGameQuery, open: searchOpen, onOpenChange: setSearchOpen } : undefined}
            updateStatus={updateStatus}
            onInstallStart={setInstallingVersion}
            onHome={() => setRoute({ name: 'library' })}
            onGames={() => setRoute({ name: 'games' })}
            onApps={() => setRoute({ name: 'apps' })}
            family={family}
            account={{ signedIn: !!session, initial: session ? (session.name?.trim() || session.email?.trim() || '?').charAt(0).toUpperCase() : null }}
            onGuides={() => setRoute({ name: 'guides' })}
            onMinecraft={minecraftEnabled ? () => setRoute({ name: 'minecraft' }) : undefined}
            onSettings={() => setRoute({ name: 'settings' })}
            developerBadge={developerApi && developerStatus?.available ? { status: developerStatus, onPress: () => setRoute((r) => ({ name: 'settings', section: 'developer', nonce: r.name === 'settings' ? (r.nonce ?? 0) + 1 : 1 })) } : undefined}
            onDownloads={() => setRoute((r) => (r.name === 'downloads' ? r : { name: 'downloads', from: r }))}
            downloadsActive={downloadsActive}
            onAccount={() => setRoute(session ? { name: 'account' } : { name: 'login' })}
          />
          {/* What the last Steam restart left behind; on every route, since Loadkit reopens on Home. */}
          <SteamChangeNotice onDismissed={() => setFocus(TOPBAR_SETTINGS_FOCUS_KEY)} />
          <ModPlayNotice onDismissed={() => setFocus(TOPBAR_SETTINGS_FOCUS_KEY)} />
          <NoControllerHint />
          <main data-scroll-viewport className="relative flex-1 overflow-y-auto pb-24">
            {/* Guides are fetched, never bundled — see main/guides.ts. `getGuides` never
                rejects, so the screen's own catch is a belt for a missing preload bridge. */}
            {route.name === 'guides' && (
              <Guides onBack={() => setRoute({ name: 'library' })}
                load={() => window.loadkit.getGuides()} />
            )}
            {route.name === 'library' && (
              <Library entries={entries} loading={!loaded} error={catalogError} onRetry={refreshCatalog} source={catalogSource}
                query={query} favorites={favorites} recent={recent} onOpen={(e) => setRoute({ name: 'detail', entry: e })}
                onOpenApps={() => setRoute({ name: 'apps' })}
                onOpenGame={(e) => setRoute({ name: 'game-details', entry: e, from: 'library' })}
                onLaunchGame={(e) => requestLaunch(e, 'library')}
                onOpenGames={() => setRoute({ name: 'games' })}
                onOpenGuides={() => setRoute({ name: 'guides' })}
                onOpenAccount={() => setRoute(session ? { name: 'account' } : { name: 'login' })} />
            )}
            {route.name === 'apps' && (
              <Library browse="apps" entries={entries} loading={!loaded} error={catalogError} onRetry={refreshCatalog} source={catalogSource}
                query={query} favorites={favorites} recent={recent} onOpen={(e) => setRoute({ name: 'detail', entry: e })} />
            )}
            {route.name === 'detail' && (
              // `nodePlatform` is process.platform as reported by the main process (IPC
              // getPlatformInfo). Detail resolves the entry's install source against it — the same
              // question installer/index.ts asks — instead of assuming Linux.
              <Detail entry={route.entry} platform={platform.nodePlatform} onBack={() => setRoute({ name: 'apps' })}
                favorited={favorites.includes(route.entry.id)}
                onToggleFavorite={session ? (on) => toggleFavorite(route.entry.id, on) : undefined} />
            )}
            {route.name === 'games' && (
              <Games query={gameQuery} onOpenRecipe={(recipe, ctx) => setRoute({ name: 'recipe', recipe, ...ctx })}
                onOpenGameDetails={(entry) => setRoute({ name: 'game-details', entry })}
                onLaunch={requestLaunch}
                onBack={() => setRoute({ name: 'library' })} />
            )}
            {route.name === 'game-details' && (
              <GameDetails entry={route.entry} tab={route.tab}
                // A mod opened from Half-Life's Mods tab: Back returns to that tab.
                onOpenGame={(entry) => setRoute({ name: 'game-details', entry, from: route.from, returnTo: { ...route, tab: 'mods' } })}
                onOpenRecipe={(recipe, ctx) => { if (isInstalledLibraryGame(route.entry)) setRoute({ name: 'recipe', recipe, ...ctx, fromGame: route.entry, gameFrom: route.from, gameTab: 'fixes' }); }}
                // requestLaunch, so automatic fixes apply from here too, but with prompt:false: the
                // interstitial exists to say "you might not know these fixes exist", and this screen
                // lists them. Prompting here would be nagging, not helping (its "View fixes" would
                // just return to this page). Apply failures still come back as the one-line notice.
                onLaunch={(entry) => requestLaunch(entry, route.from, { prompt: false })}
                onBack={() => setRoute(route.returnTo ?? originRoute(route.from))} />
            )}
            {route.name === 'minecraft' && minecraftEnabled && <MinecraftRoute />}
            {route.name === 'pre-launch' && (
              <PreLaunch entry={route.entry} pending={route.pending} notice={route.notice} family={family}
                loadStatus={(recipe) => window.loadkit.recipeApplyStatus({ recipe, installDir: route.entry.installed.installDir, gameKey: `${route.entry.installed.store}:${route.entry.installed.appId}` })}
                // User-initiated apply (NOT automatic:true): the person just pressed Apply and play.
                applyRecipe={async (recipe) => {
                  const result = await window.loadkit.applyRecipe({ recipe, installDir: route.entry.installed.installDir, gameKey: `${route.entry.installed.store}:${route.entry.installed.appId}` });
                  return result.ok ? { ok: true } : { ok: false, message: result.reason };
                }}
                onDone={() => setRoute(originRoute(route.from))}
                // Apply and play launches from inside the sheet, so this screen stays up to show any failure notice.
                onLaunch={() => { void doLaunch(route.entry); }}
                onPlay={() => { const e = route.entry; setRoute(originRoute(route.from)); void doLaunch(e); }}
                onDismissed={() => { const e = route.entry; setRoute(originRoute(route.from)); void doLaunch(e); }}
                onViewFixes={() => setRoute({ name: 'game-details', entry: route.entry, from: route.from, tab: 'fixes' })} />
            )}
            {route.name === 'recipe' && (
              // Back returns where the user actually came from. Always routing to `games` would
              // silently discard the game-details screen they opened this recipe from, which reads
              // as the app losing their place.
              <RecipeView recipe={route.recipe} installDir={route.installDir} gameKey={route.gameKey}
                onBack={() => setRoute(route.returnTo ?? backFromRecipe(route.fromGame, route.gameFrom, route.gameTab))} />
            )}
            {route.name === 'downloads' && (
              <Downloads onBack={() => setRoute(route.from ?? { name: 'library' })}
                installs={appInstalls}
                onOpenRecipe={(recipe, ctx) => setRoute({ name: 'recipe', recipe, ...ctx, returnTo: route })}
                onOpenGame={(entry) => setRoute({ name: 'game-details', entry, returnTo: route })}
                onInstallStart={setInstallingVersion} />
            )}
            {route.name === 'settings' && <Settings key={`${route.section ?? 'default'}-${route.nonce ?? 0}`} initialSection={route.section} onBack={() => setRoute({ name: 'library' })} onInstallStart={setInstallingVersion} />}
            {route.name === 'login' && (
              <Login onBack={() => setRoute({ name: 'library' })}
                onAuthed={(s: Session) => { acceptSession(s); refreshLibrary(); setRoute({ name: 'account' }); }} />
            )}
            {route.name === 'account' && session && (
              <Account session={session} mode={presentation === 'big-picture' || (presentation === 'auto' && expectsController(platform)) ? 'big-picture' : 'desktop'} onBack={() => setRoute({ name: 'library' })}
                onSignedOut={() => { acceptSession(null); setFavorites([]); setRecent([]); setRoute({ name: 'library' }); }} />
            )}
            {route.name === 'account' && !session && (
              <Login onBack={() => setRoute({ name: 'library' })}
                onAuthed={(s: Session) => { acceptSession(s); refreshLibrary(); setRoute({ name: 'account' }); }} />
            )}
          </main>
          <ButtonHintBar family={family} hints={hintsFor(route.name)} />
          {/* Press Play's confirm sheet and result reveal, over whatever route is showing. */}
          <PressPlayLayer />
        </>
      )}
    </div>
  );
}
