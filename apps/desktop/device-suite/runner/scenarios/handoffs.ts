// Spec scenarios 1-7: the pad moves cleanly between Loadkit, games and Steam's menu. One run launches
// Loadkit from Steam, launches each game from it with the fake pad, and checks that the pad is in the
// right place within 500 ms after every handoff, and that nothing leaks to the window behind.
import { LOADKIT_PROCESS, LOADKIT_RUNGAMEID_URL, RUNNING_GAME_PROCESS, STEAM_UI_APP, type RunContext } from '../context';
import { stopAll } from '../cleanup';
import {
  ChannelNotReachableError,
  type ChannelHello,
  type FocusInfo,
  type FocusWaitResult,
  type PadPlugResult,
  type PadPressResult,
  type ProcFindResult,
  type SteamLogMark,
  type SteamLogSince,
} from '../helper-client';
import { probeHandback } from '../measure';
import { READY_CHECKS } from '../preflight';
import type { CheckResult } from '../results';
import type { Scenario } from './index';
import { CannotReachError, isAt, NAV_REPORT_MS, navigateTo, sleep, type NavTarget } from './navigate';
import {
  actedSince, check, describeFocus, deviceNow, evidenceFor, failed, measureWithoutRealPad, navChangesSince, openChannel, probeLines,
  LOADKIT_PIN_URL, REAL_PAD_MARGIN_MS, REAL_PAD_USED, REAL_TIMING, realPadPressedSince, strayUrl, suitePresses, toLoadkit, toProbeGame, toSteam, waitUntil, type Observer, type Timing,
} from './observe';
import { nodesOf } from './pads';
import { selects } from '../select';

export const NO_STEAM_PAD = 'no fake pad Steam accepts';
/** What the suite's pad poses as when no model is known to be wrapped by Steam. Loadkit reads it either way. */
export const FALLBACK_MODEL = 'xbox360';

// ---- Per-game config: the part that needs the real device -----------------------------------------
// Loadkit gives library tiles Norigin's automatic keys (`sn:focusable-item-N`), which say nothing about
// which game a tile is, so tiles are found by LABEL: the test channel's `nav.label` is the focused
// element's aria-label, title or text. A Games tile has no aria-label, so its label is its text: the
// store badge ("Steam", "Mod", ...) first, then the game's name, then status chips (Games.tsx GameTile),
// capped at 80 characters. The patterns allow a short badge in front of the name and are anchored so a
// chip such as "Needs Half-Life" on another tile cannot match. They are read from the code, not yet
// from a device: check them against the first nav trail (Task 14). Buttons are matched by their key
// or their text (`Play`, `Launch`); the routes and `settings-nav-quit` are real.
export type GameId = 'halflife' | 'theyhunger' | 'alanwake' | 'probe' | 'kiosk';
export type GameSpec = {
  id: GameId;
  name: string;
  /** Required and not ready fails; optional and not ready is skipped. A tile that is not in the library counts as not ready. */
  required: boolean;
  /** A device shell command whose exit code says it is installed; null when only the tile can tell. */
  ready: string | null;
  /** Each target is navigated to, then confirmed with `a`. */
  launch: NavTarget[];
  /** How to tell the game is in front: Steam's app id, or a command-line pattern whose lowest pid owns the window. */
  front: { app: number } | { process: string };
  /** Set while the suite cannot run this game safely: its checks report skipped with this reason and nothing is launched. */
  parked?: string;
  /** Loadkit starts it inside its own Steam launch (an added game or app), so it runs under Loadkit's app id and Loadkit's own input pin is no leak. */
  insideLoadkit?: boolean;
};
const PLAY: NavTarget = { route: 'game-details', focusMatches: /^game-details::play$|^Play$/ };
/** A mod's page has its own Play: "Play <mod>", keyed `managed-mod-play-<installation>` (ModManagement.tsx ModPrimaryActions). */
const MOD_PLAY: NavTarget = { route: 'game-details', focusMatches: /^managed-mod-play-[0-9a-f]+$|^Play They Hunger$/ };
const gamesTile = (name: RegExp): NavTarget => ({ route: 'games', focusMatches: name, tile: true });
/**
 * A big library is too long to walk tile by tile, so each game first narrows the Games grid with the filter bar (GamesFilterBar.tsx:
 * the Show segment, then the Store dropdown). The filter lives only for the Loadkit session the suite started, so nothing of the
 * user's changes; every game sets both, because the previous game's filter is still on.
 */
/** The Store dropdown's options, top to bottom: All, then STORE_LABEL's stores without mods (GamesFilterBar.tsx STORE_OPTIONS). */
export const STORE_OPTION_KEYS = ['all', 'steam', 'epic', 'gog', 'battlenet', 'manual'].map((s) => `games-bar::store::opt::${s}`);
/**
 * The filter bar's first line, left to right (GamesFilterBar.tsx). The bar wraps on the device: Clear (while a filter is on), Sort and
 * info sit on a second line between it and the grid, so up from the grid lands on them first.
 */
export const FILTER_BAR_KEYS = [
  'kind::all', 'kind::games', 'kind::mods', 'status::all', 'status::installed', 'status::not-installed', 'status::has-fixes', 'status::pinned',
  'store', 'platform',
].map((k) => `games-bar::${k}`);
const filterGames = (kind: 'all' | 'games' | 'mods', store: 'all' | 'steam' | 'manual'): NavTarget[] => [
  { route: 'games', focusMatches: new RegExp(`^games-bar::kind::${kind}$`), row: FILTER_BAR_KEYS },
  { route: 'games', focusMatches: /^games-bar::store$/, row: FILTER_BAR_KEYS },
  { route: 'games', focusMatches: new RegExp(`^games-bar::store::opt::${store}$`), list: STORE_OPTION_KEYS },
];
export const GAMES: GameSpec[] = [
  { id: 'halflife', name: 'Half-Life', required: true, ready: READY_CHECKS.halflife, front: { app: 70 },
    launch: [...filterGames('games', 'steam'), gamesTile(/^.{0,12}Half-Life(?!\s*[:\d])/i), PLAY] },
  { id: 'theyhunger', name: 'They Hunger', required: true, ready: READY_CHECKS.theyhunger, front: { app: 70 },
    // A mod tile's badge is longer: "THMod · Half-LifeThey Hunger…" on the device.
    launch: [...filterGames('mods', 'all'), gamesTile(/^.{0,24}They Hunger/i), MOD_PLAY] },
  // Guesses for the two optional games; a miss only skips them.
  { id: 'alanwake', name: 'Alan Wake Remastered', required: false, ready: null, front: { process: 'AlanWake' },
    // On the Steam Machine (2026-10-29) Loadkit started it through Heroic and Proton: slower than the focus wait, out of reach of
    // the suite's process stops, and Loadkit's Steam launch stayed "running" with it, so Steam refused the next Loadkit start.
    parked: 'an Epic game started through Heroic outlives the cleanup (the suite cannot stop it yet)',
    launch: [...filterGames('games', 'all'), gamesTile(/^.{0,12}Alan Wake Remastered/i), PLAY] },
  { id: 'probe', name: 'the probe game', required: true, ready: READY_CHECKS.probe, front: { process: 'probe_game\\.py' }, insideLoadkit: true,
    launch: [...filterGames('games', 'manual'), gamesTile(/^.{0,12}Loadkit probe game/i), PLAY] },
  { id: 'kiosk', name: 'the web-app kiosk', required: false, ready: null, front: { process: 'com\\.google\\.Chrome.*--kiosk' }, insideLoadkit: true,
    launch: [{ route: 'apps', focusMatches: /kiosk/i, tile: true }, { route: 'detail', focusMatches: /^Launch$/ }] },
];

/**
 * Which scripts that press into Steam's own UI have been checked on the device, with someone watching the TV. A check whose
 * script is not verified reports `skipped` and presses nothing into Steam's UI; checks that only read Steam's log still run.
 * - `menu`: Guide opens and closes Steam's menu, presses into Steam's home, and the log lines `quitLoadkit` waits for.
 *   Verified in the attended pass of 2026-10-30.
 * - `switcher`: Guide + Down + A to switch between Loadkit and a game. Not verified: the attended pass couldn't reach the
 *   switcher because of ticket 01a18e1b, since fixed by the pin following the focused app. Until someone watches it run, the
 *   script is a guess (Guide + Down + A could land on Steam's Power menu).
 */
export type SteamUiVerified = { menu: boolean; switcher: boolean };
export const STEAM_UI_VERIFIED: SteamUiVerified = { menu: true, switcher: false };
export const STEAM_UI_UNVERIFIED = 'Steam UI script not verified (attended pass pending)';
export const STEAM_SWITCHER_UNVERIFIED = "Steam's switcher not verified: its script still needs a pass with someone watching the TV (ticket 01a18e1b)";

/** Steam's own UI as a pad drives it, as the attended pass found it (the switch scripts are still guesses: see above). */
export const STEAM_UI = {
  menuOpen: 'guide',
  /** B goes to the window under the menu, not to Steam: only Guide closes it. */
  menuClose: 'guide',
  /** Presses that must reach only the menu. */
  menuProbe: ['down', 'down', 'up'],
  switchToLoadkit: ['guide', 'down', 'a'],
  switchToGame: ['guide', 'down', 'a'],
};
/** Harmless presses sent into a game with no signal of its own. */
const GAME_PRESSES = ['down', 'up', 'right', 'left'];
/** In Steam's log: the pin released, and Loadkit's window going away (seen as `Game process removed: AppID 3219050300 ...`). */
export const RELEASE_LINE = /forceinputappid\/0/i;
const CLOSE_LINE = /Game process removed: AppID 3219050300\b/;
export const OWN_LAUNCH_URL = /rungameid\/13825715762712543232/;
/** Settings' section list, top to bottom (SettingsSectionNav.tsx; Developer only after its hidden unlock), with Quit last. */
const SETTINGS_NAV_LIST = ['display', 'storage', 'updates', 'privacy', 'beta', 'device', 'developer', 'quit'].map((id) => `settings-nav-${id}`);
const MENU_OPEN_WAIT_MS = 3000;

/** Loadkit's main pid (0 before it starts), and the nodes of the suite's pad, which say whose presses count. */
export type Lk = { pid: number; nodes: string[] };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

class NotInLibrary extends Error {}

export function createHandoffs(timing: Partial<Timing> = {}, games: GameSpec[] = GAMES, steamUiVerified: SteamUiVerified = STEAM_UI_VERIFIED): Scenario {
  const t: Timing = { ...REAL_TIMING, ...timing };
  return {
    id: 'handoff',
    title: 'Handoffs between Loadkit, games and Steam (spec 1-7)',
    timeoutMs: 25 * 60_000,
    run: (ctx) => runHandoffs(ctx, t, games, steamUiVerified),
  };
}
export const handoffs = createHandoffs();

// ---- small device helpers ---------------------------------------------------------------------------
export const find = async (ctx: RunContext, pattern: string) => (await ctx.h.request<ProcFindResult>('proc.find', { pattern })).pids;
export const steamMark = (ctx: RunContext) => ctx.h.request<SteamLogMark>('steamlog.mark');

/** A press, then a pause so Loadkit's nav report settles. Returns the key-down's time. */
async function padPress(ctx: RunContext, t: Timing, button: string): Promise<number> {
  const { at } = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button });
  await sleep(t.settleMs);
  return at;
}

/**
 * Runs `fn` with the helper's focus history on (it records every focus change, so a handback is timed from the change and not from
 * when someone looked). The history costs an xprop every 10 ms, so it is off again afterwards, unless the scenario keeps it on for
 * its whole run (`ctx.focusWatching`), as handoffs and crash do: latency samples must never be taken with it running.
 */
export async function withFocusWatch<T>(ctx: Pick<RunContext, 'h' | 'focusWatching'>, fn: () => Promise<T>): Promise<T> {
  const own = ctx.focusWatching !== true;
  await ctx.h.request('focus.watch');
  try {
    return await fn();
  } finally {
    if (own) await ctx.h.request('focus.unwatch').catch(() => {});
  }
}

/** Evidence for a failure that has no better start than "recently". */
export const recently = (ctx: RunContext) => (ctx.h.channelLog().at(-1)?.at ?? 10_000) - 10_000;

/**
 * Starts Loadkit through Steam. Steam's `rungameid` for a running Loadkit would not start a second one
 * but switch to it (or do something else unplanned), so this only goes ahead once nothing matching
 * Loadkit is left (the reaper and AppImage children of a quit one can outlive its main process briefly).
 */
export async function startLoadkit(ctx: RunContext, t: Timing): Promise<{ pid: number; startAt: number; hello: ChannelHello['hello'] }> {
  let left: number[] = [];
  const clear = await waitUntil(async () => {
    left = await find(ctx, LOADKIT_PROCESS);
    return left.length === 0;
  }, t.focusMs, t.pollMs);
  if (!clear) throw new Error(`Loadkit is still running (pids ${left.join(', ')}), so it was not started again`);
  return withFocusWatch(ctx, async () => {
    const since = await deviceNow(ctx);
    await ctx.h.request('steam.url', { url: LOADKIT_RUNGAMEID_URL });
    // `hello.pid` is Loadkit's main process, the owner of its window.
    const { hello } = await openChannel(ctx, t.connectMs);
    // From before the launch: the window may well have taken focus before the channel opened, and the clock starts then.
    const front = await ctx.h.request<FocusWaitResult>('focus.wait', { pid: hello.pid, timeoutMs: t.focusMs, since }, t.focusMs + 5000);
    return { pid: hello.pid, startAt: front.at, hello };
  });
}

/**
 * A Loadkit just started drops its first presses and reports nothing for them, which a walk cannot tell from a report still on its
 * way. Before a walk that follows a start with no handback, Down is pressed until Loadkit acts on one and reports where it went.
 */
export async function untilLoadkitTakesPresses(ctx: RunContext, t: Timing): Promise<void> {
  const since = await deviceNow(ctx);
  for (let i = 0; i < TAKES_PRESS_TRIES; i++) {
    const { at } = await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: 'down' });
    const took = await waitUntil(async () => {
      const acted = actedSince(ctx, at)[0];
      return acted !== undefined && ctx.h.channelLog().some((e) => e.t === 'nav' && e.at >= acted.at + NAV_REPORT_MS - 30);
    }, t.takesPressMs, t.pollMs);
    if (took) return;
  }
  // Builds with LOAD-155 report the presses that reached no input hook; older ones report nothing, so this reads 0.
  const dropped = ctx.h.channelLog().filter((e) => e.t === 'press' && e.fate === 'dropped' && e.at >= since);
  const why = [...new Set(dropped.map((e) => (e.t === 'press' && e.why) || 'unknown'))].join(', ');
  throw new Error(`Loadkit took none of ${TAKES_PRESS_TRIES} presses after it started (${dropped.length} reported dropped${why ? `: ${why}` : ''})`);
}
const TAKES_PRESS_TRIES = 10;

/**
 * The result of probing the new owner for a press, with the evidence on a non-pass. An observer a real pad can
 * fool (the probe game's log, Steam's frames) is checked afterwards: a real pad pressed during the window fails
 * the check at once, whatever the probe saw. The handback is not measured again, because the focus change it is
 * timed from cannot be triggered again from here; a sample taken later could not show the 500 ms limit.
 * `realPadGuard: false` is for a caller that wraps the whole measurement itself.
 */
export async function handback(
  ctx: RunContext, t: Timing, id: string,
  o: { startAt: number; obs: Observer; what: string; mark: SteamLogMark; model?: string | null; realPadGuard?: boolean },
): Promise<CheckResult> {
  const r = await probeHandback(ctx.h, {
    startAt: o.startAt, tag: ctx.tag, lands: o.obs.lands, elsewhere: o.obs.elsewhere, buttons: o.obs.buttons, now: () => deviceNow(ctx),
  });
  if (o.obs.realPadSensitive && o.realPadGuard !== false && (await realPadPressedSince(ctx, o.startAt - REAL_PAD_MARGIN_MS))) {
    return failed(ctx, id, `${REAL_PAD_USED}; handback time not measured, rerun`, { since: o.startAt, mark: o.mark, notes: o.obs.notes, model: o.model });
  }
  const timings = r.ms === null ? undefined : { handbackMs: r.ms };
  if (r.pass) return check(id, 'pass', `pad worked ${r.ms} ms after ${o.what}`, { timings, model: o.model });
  const detail = r.leaks.length > 0
    ? `a press went somewhere else: ${r.leaks[0]}`
    : r.ms === null ? `no press landed after ${o.what}${o.obs.notes.length > 0 ? ` (${o.obs.notes.at(-1)})` : ''}` : `pad worked only ${r.ms} ms after ${o.what} (limit 500)`;
  return failed(ctx, id, detail, { since: o.startAt, mark: o.mark, notes: [...o.obs.notes, ...r.leaks.map((l) => `leak: ${l}`)], timings, model: o.model });
}

// ---- the scenario -------------------------------------------------------------------------------------
/** Every scenario starts with Steam's home in front: nothing of Loadkit's or a game's may be running. */
export async function assertIdle(ctx: RunContext): Promise<void> {
  const loadkit = await find(ctx, LOADKIT_PROCESS);
  const running = await find(ctx, RUNNING_GAME_PROCESS);
  if (loadkit.length > 0 || running.length > 0) throw new Error(`the device is not idle: pids ${[...loadkit, ...running].join(', ')} are running`);
}

async function runHandoffs(ctx: RunContext, t: Timing, games: GameSpec[], verified: SteamUiVerified): Promise<CheckResult[]> {
  await assertIdle(ctx);
  const results: CheckResult[] = [];
  // The helper records every focus change from here on, so handbacks are timed from the change itself and `lands` can ask who had focus when.
  await ctx.h.request('focus.watch');
  ctx.focusWatching = true;
  const pad = await ctx.h.request<PadPlugResult>('pad.plug', { model: ctx.steamModel ?? FALLBACK_MODEL, tag: ctx.tag });
  try {
    const lk: Lk = { pid: 0, nodes: nodesOf(pad) };
    const started = await startLoadkit(ctx, t);
    lk.pid = started.pid;
    const mark = await steamMark(ctx);
    // Always done: it is also what gets Loadkit to take presses (the first ones after it takes focus are ignored),
    // which everything after it relies on. It is reported only when asked for.
    const launch = await handback(ctx, t, 'handoff.launch', {
      startAt: started.startAt, mark, what: 'Loadkit took focus',
      obs: toLoadkit(ctx, t, { pid: lk.pid, mark, ignoreUrls: OWN_LAUNCH_URL }),
    });
    if (wanted(ctx, 'handoff.launch')) results.push(launch);
    await sleep(t.settleMs);
    // With `--only`, a game none of whose checks were asked for is not even walked to.
    for (const spec of games) if (checkIdsOf(spec).some((id) => wanted(ctx, id))) await playGame(ctx, t, spec, lk, results, verified);
    if (wanted(ctx, 'handoff.steamMenu.overLoadkit')) await menuOverLoadkit(ctx, t, lk, results, verified);
    if (wanted(ctx, 'handoff.quitLoadkit')) await quitLoadkit(ctx, t, lk, results, verified);
  } finally {
    // A failed run must leave nothing in front for the next scenario; the runner's own cleanup is the backstop.
    await stopAll(ctx.h, [RUNNING_GAME_PROCESS, LOADKIT_PROCESS]).catch(() => {});
    await ctx.h.request('pad.unplug', { tag: ctx.tag }).catch(() => {});
    ctx.focusWatching = false;
    await ctx.h.request('focus.unwatch').catch(() => {});
  }
  return results;
}

// ---- one game ---------------------------------------------------------------------------------------------
export function launchFromLoadkit(ctx: RunContext, t: Timing, spec: GameSpec): Promise<{ at: number; pid: number }> {
  return withFocusWatch(ctx, () => launchWatched(ctx, t, spec));
}

async function launchWatched(ctx: RunContext, t: Timing, spec: GameSpec): Promise<{ at: number; pid: number }> {
  // The game's window may take focus while the last press is still settling; asking from before the walk keeps the clock on the change.
  const since = await deviceNow(ctx);
  // The A that confirmed the step before: each walk first waits for Loadkit's report of where it went.
  let after: number | undefined;
  let before: NavTarget | undefined;
  for (const step of spec.launch) {
    try {
      try {
        await navigateTo(ctx, step, 100, { settleMs: t.settleMs, after });
      } catch (e) {
        // A doubled press (a pad Steam wraps, read twice by Loadkit) opens the dropdown and closes it again, leaving the selection
        // on what opened it: open it once more. Anywhere else, an A would land on something no step matched, so it is not pressed.
        const reopen = step.list && before && e instanceof CannotReachError && e.message.includes('the list is not open') && isAt(ctx.h.channelLog(), before);
        if (!reopen) throw e;
        after = await padPress(ctx, t, 'a');
        await navigateTo(ctx, step, 100, { settleMs: t.settleMs, after });
      }
    } catch (e) {
      // Only "walked the whole games list and it is not there" is not-ready; never getting to the list is a failure of its own.
      throw step.tile && e instanceof CannotReachError && e.route === step.route ? new NotInLibrary(e.message) : e;
    }
    after = await padPress(ctx, t, 'a');
    before = step;
  }
  if ('app' in spec.front) return withPid(await ctx.h.request<FocusWaitResult>('focus.wait', { app: spec.front.app, game: true, timeoutMs: t.focusMs, since }, t.focusMs + 5000), spec.name);
  const front = spec.front;
  const pids = await waitUntil(async () => {
    const found = await find(ctx, front.process);
    return found.length > 0 && found;
  }, t.focusMs, t.pollMs);
  if (!pids) throw new Error(`${spec.name} did not start (nothing matches ${front.process})`);
  return withPid(await ctx.h.request<FocusWaitResult>('focus.wait', { pid: Math.min(...pids), timeoutMs: t.focusMs, since }, t.focusMs + 5000), spec.name);
}

/** Focus can name an app gamescope lists no pid for (a window still opening); the scenarios need the pid to signal and watch the game. */
function withPid(f: FocusWaitResult, what: string): { at: number; pid: number } {
  if (f.pid === null) throw new Error(`${what} has focus (app ${f.app}) but gamescope lists no pid for its window`);
  return { at: f.at, pid: f.pid };
}

const STEAM_SIDE = ['handoff.switchToLoadkit', 'handoff.switchToGame', 'handoff.steamMenu.overGame'];
/** Every check a game's run produces. */
const checkIdsOf = (spec: GameSpec): string[] => [
  `handoff.game.${spec.id}.held`, ...(spec.id === 'probe' ? ['handoff.game.probe.lands', ...STEAM_SIDE] : []), `handoff.gameQuit.${spec.id}`,
];
/** Is this check asked for (`--only`)? Always, without it. */
const wanted = (ctx: RunContext, id: string) => selects(ctx.only, id);

async function playGame(ctx: RunContext, t: Timing, spec: GameSpec, lk: Lk, results: CheckResult[], verified: SteamUiVerified): Promise<void> {
  const probe = spec.id === 'probe';
  const steamSide = STEAM_SIDE;
  // Only what was asked for is reported, and only that is filled in as failed when the game goes wrong.
  const pending = new Set(checkIdsOf(spec).filter((id) => wanted(ctx, id)));
  const push = (r: CheckResult) => (pending.delete(r.id), results.push(r));
  const pushAll = (make: (id: string) => CheckResult) => [...pending].forEach((id) => push(make(id)));
  if (spec.parked) return pushAll((id) => check(id, 'skipped', `parked: ${spec.parked}`));
  // A failed walk's evidence starts where this game's walk did, so the whole walk is in its trail.
  const walkStart = ctx.h.channelLog().at(-1)?.at ?? 0;
  const model = ctx.steamModel;
  try {
    if (spec.ready) {
      const r = await ctx.ssh.exec(spec.ready);
      if (r.code !== 0) throw new NotInLibrary(`${spec.name} is not installed or not launchable (${spec.ready} exited ${r.code})`);
    }
    const front = await launchFromLoadkit(ctx, t, spec);
    const mark = await steamMark(ctx);

    if (probe) {
      // The press that handback sends is the only one the game gets, so `held` needs it too; it is reported only when asked for.
      if (wanted(ctx, 'handoff.game.probe.lands') || wanted(ctx, 'handoff.game.probe.held')) {
        const lands = await handback(ctx, t, 'handoff.game.probe.lands', {
          startAt: front.at, mark, what: 'the probe game took focus', obs: toProbeGame(ctx, t, { mark, ignoreUrls: spec.insideLoadkit ? LOADKIT_PIN_URL : undefined }),
        });
        if (wanted(ctx, 'handoff.game.probe.lands')) push(lands);
      }
    } else {
      for (const button of GAME_PRESSES) await padPress(ctx, t, button);
    }
    await sleep(t.quietMs);
    if (wanted(ctx, `handoff.game.${spec.id}.held`)) push(await heldCheck(ctx, spec, front, mark, lk.nodes));

    if (probe && model === null) for (const id of steamSide.filter((id) => wanted(ctx, id))) push(check(id, 'skipped', NO_STEAM_PAD));
    // A step whose script is not verified is skipped and never run, not even as another step's setup.
    const unverified = (id: string) => (!verified.menu ? STEAM_UI_UNVERIFIED : !verified.switcher && id !== 'handoff.steamMenu.overGame' ? STEAM_SWITCHER_UNVERIFIED : null);
    if (probe && model !== null) for (const id of steamSide.filter((id) => wanted(ctx, id) && unverified(id))) push(check(id, 'skipped', unverified(id)!));
    if (probe && model !== null && verified.menu) {
      // Each step starts with `from` in front and leaves `to` in front. A step asked for whose `from` is not what the steps before it left
      // gets the switch that puts it right first, unreported: switchToGame needs Loadkit in front, overGame needs the game in front (so
      // after switchToLoadkit it is preceded by switchToGame).
      type Front = 'game' | 'loadkit';
      // A switch leaves things as the next step needs them only when it passed; the menu also when only presses leaked to the game.
      const switched = (r: CheckResult): StepResult => ({ result: r, settled: r.status === 'pass' });
      const steps: { id: string; from: Front; to: Front; run: () => Promise<StepResult> }[] = [
        { id: 'handoff.switchToLoadkit', from: 'game', to: 'loadkit', run: async () => switched(await switchTo(ctx, t, 'handoff.switchToLoadkit', STEAM_UI.switchToLoadkit, lk.pid, 'Loadkit', model, (m) => toLoadkit(ctx, t, { pid: lk.pid, mark: m }))) },
        { id: 'handoff.switchToGame', from: 'loadkit', to: 'game', run: async () => switched(await switchTo(ctx, t, 'handoff.switchToGame', STEAM_UI.switchToGame, front.pid, 'the game', model, (m) => toProbeGame(ctx, t, { mark: m, ignoreUrls: LOADKIT_PIN_URL }))) },
        { id: 'handoff.steamMenu.overGame', from: 'game', to: 'game', run: () => steamMenu(ctx, t, 'handoff.steamMenu.overGame', { ownerPid: front.pid, owner: 'game', model }) },
      ];
      const sequence: typeof steps = [];
      let inFront: Front = 'game'; // the game is in front after the launch
      // Unverified steps are left out, so none is needed as a fix: overGame alone starts where the launch left it, with the game in front.
      for (const x of steps.filter((x) => wanted(ctx, x.id) && !unverified(x.id))) {
        if (x.from !== inFront) {
          const fix = steps.find((s) => s.from === inFront && s.to === x.from)!;
          sequence.push(fix);
          inFront = fix.to;
        }
        sequence.push(x);
        inFront = x.to;
      }
      for (const { id, run: step } of sequence) {
        let r: CheckResult;
        let settled: boolean;
        try {
          ({ result: r, settled } = await step());
        } catch (e) {
          if (e instanceof ChannelNotReachableError || wanted(ctx, id)) throw e;
          throw new Error(`${id} (setup for a later check) failed: ${message(e)}`);
        }
        if (wanted(ctx, id)) push(r);
        if (settled) continue;
        // Where the pad and the windows are is now unknown, so the rest cannot be judged: put things back and say why.
        await recover(ctx, t, spec, lk);
        pushAll((id) => check(id, 'fail', `not run: ${r.id} failed first`));
        return;
      }
    }

    if (!wanted(ctx, `handoff.gameQuit.${spec.id}`)) {
      // Not asked for, but the game cannot be left running: stop it and get Loadkit back in front.
      await recover(ctx, t, spec, lk);
      return;
    }
    const quit = await gameQuit(ctx, t, spec, front.pid, lk.pid);
    push(quit);
    // A quit that landed on Steam leaves Loadkit behind it; the next game must start from a clean state.
    if (quit.status !== 'pass') await recover(ctx, t, spec, lk);
  } catch (e) {
    if (e instanceof ChannelNotReachableError) throw e;
    if (e instanceof NotInLibrary && !spec.required) pushAll((id) => check(id, 'skipped', `not ready: ${e.message}`));
    else {
      // The nav trail and the focus read show where the walk ended, whether or not it was "not ready".
      const evidence = await evidenceFor(ctx, `handoff.game.${spec.id}`, { since: Math.min(walkStart, recently(ctx)) });
      const detail = e instanceof NotInLibrary ? `required game not ready: ${e.message}` : message(e);
      pushAll((id) => check(id, 'fail', detail, { evidence }));
    }
    await recover(ctx, t, spec, lk);
  }
}

/** "Held": while the game is in front Loadkit acts on nothing, its selection stays put, and Steam runs no URL. */
async function heldCheck(ctx: RunContext, spec: GameSpec, front: { at: number; pid: number }, mark: SteamLogMark, nodes: string[]): Promise<CheckResult> {
  const id = `handoff.game.${spec.id}.held`;
  const problems = [
    ...actedSince(ctx, front.at).map((p) => `Loadkit acted on ${p.intent} (${p.path}) at ${p.at}`),
    ...navChangesSince(ctx, front.at).map((n) => `Loadkit's selection moved to ${n.route}:${n.focus} at ${n.at}`),
  ];
  const url = await strayUrl(ctx, mark, spec.insideLoadkit ? LOADKIT_PIN_URL : undefined);
  if (url) problems.push(url);
  const f = await ctx.h.request<FocusInfo>('focus.read');
  if (f.pid !== front.pid) problems.push(`focus left the game: ${describeFocus(f)}`);
  if (problems.length > 0) return failed(ctx, id, problems.join('; '), { since: front.at, mark, notes: problems });
  // Nothing acted because nothing arrived is not "held": a silent channel would pass every leak check.
  // Only a press event for the suite's pad shows the gate saw anything (a gate or nav event alone would let a dead evdev path through).
  const presses = suitePresses(ctx, nodes, front.at);
  const held = presses.filter((e) => e.fate === 'held').length;
  if (presses.length === 0) {
    // A Steam game over a pad Steam wraps: Loadkit reads only Steam's node for that pad, and it was silent here (Steam Machine,
    // 2026-11-06). The gameQuit check right after this one proves Loadkit still reads the pad.
    if (!spec.insideLoadkit && nodes.length > 1) return check(id, 'pass', `${spec.name} stayed in front (pid ${front.pid}); Loadkit saw none of the presses, so it acted on none`);
    return failed(ctx, id, "no presses reached Loadkit's gate: channel silent?", { since: front.at, mark });
  }
  return check(id, 'pass', `${spec.name} stayed in front (pid ${front.pid}); Loadkit held ${held} press events and acted on none`);
}

async function switchTo(
  ctx: RunContext, t: Timing, id: string, script: string[], pid: number, who: string, model: string,
  observer: (mark: SteamLogMark) => Observer,
): Promise<CheckResult> {
  // The handback's clock starts when the focus changed, as the helper's focus history saw it: no settle after the last press
  // (the change comes right after it), and the wait asks from just before that press, so a late look cannot start the clock late.
  for (const button of script.slice(0, -1)) await padPress(ctx, t, button);
  const to = await withFocusWatch(ctx, async () => {
    const since = await deviceNow(ctx);
    await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: script.at(-1)! });
    return ctx.h.request<FocusWaitResult>('focus.wait', { pid, timeoutMs: t.focusMs, since }, t.focusMs + 5000);
  });
  const mark = await steamMark(ctx);
  return handback(ctx, t, id, { startAt: to.at, mark, what: `switching to ${who}`, obs: observer(mark), model });
}

/** A step's result, and whether it left things as the steps after it need them (`settled`). */
type StepResult = { result: CheckResult; settled: boolean };

/**
 * Steam's menu over `owner`: the menu opens, takes every press, and on close the pad is back with `owner` in 500 ms.
 * It reads the probe game's log (and the handback does), so a real pad pressed meanwhile gets the whole check run once
 * more; a second time fails it. `settled` when the pad came back to `owner`, even if presses leaked to it meanwhile.
 */
async function steamMenu(
  ctx: RunContext, t: Timing, id: string, o: { ownerPid: number; owner: 'Loadkit' | 'game'; model: string },
): Promise<StepResult> {
  const start = await deviceNow(ctx);
  const guarded = await measureWithoutRealPad(ctx, start, () => steamMenuOnce(ctx, t, id, o));
  if (guarded === null) return { result: await failed(ctx, id, REAL_PAD_USED, { since: start, mark: await steamMark(ctx), model: o.model }), settled: false };
  return guarded.value;
}

async function steamMenuOnce(
  ctx: RunContext, t: Timing, id: string, o: { ownerPid: number; owner: 'Loadkit' | 'game'; model: string },
): Promise<StepResult> {
  const unsettled = async (r: CheckResult | Promise<CheckResult>): Promise<StepResult> => ({ result: await r, settled: false });
  const mark = await steamMark(ctx);
  // The menu keeps the owner's window and pid in focus: only the focused app changes, to Steam's UI, and back on close.
  const owner = await ctx.h.request<FocusInfo>('focus.read');
  if (owner.pid !== o.ownerPid || owner.app === STEAM_UI_APP || owner.app === null) {
    return unsettled(failed(ctx, id, `the ${o.owner} was not in front before Guide: ${describeFocus(owner)}`, { since: recently(ctx), mark, model: o.model }));
  }
  const openAt = (await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: STEAM_UI.menuOpen })).at;
  const opened = await ctx.h.request<FocusWaitResult>('focus.wait', { app: STEAM_UI_APP, timeoutMs: MENU_OPEN_WAIT_MS, since: openAt }, MENU_OPEN_WAIT_MS + 5000)
    .then((f) => f, () => null);
  if (!opened) return unsettled(failed(ctx, id, `Steam's menu did not open: the focused app stayed ${owner.app} (the ${o.owner})`, { since: openAt, mark, model: o.model }));
  await sleep(t.menuTakesPadMs);
  for (const button of STEAM_UI.menuProbe) await padPress(ctx, t, button);
  const closeAt = (await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: STEAM_UI.menuClose })).at;
  const back = await ctx.h.request<FocusWaitResult>('focus.wait', { app: owner.app, timeoutMs: t.focusMs, since: closeAt }, t.focusMs + 5000);
  if (back.pid !== o.ownerPid) return unsettled(failed(ctx, id, `Steam's menu closed onto another window: ${describeFocus(back)}`, { since: closeAt, mark, model: o.model }));

  const got = o.owner === 'Loadkit'
    ? actedSince(ctx, openAt, closeAt).map((p) => `Loadkit acted on ${p.intent} at ${p.at}`)
    : (await probeLines(ctx, openAt, closeAt)).map((l) => `the game logged ${l.button} at ${l.at}`);
  const after = await steamMark(ctx);
  const result = await handback(ctx, t, id, {
    startAt: back.at, mark: after, model: o.model, what: `closing Steam's menu over the ${o.owner}`, realPadGuard: false,
    obs: o.owner === 'Loadkit' ? toLoadkit(ctx, t, { pid: o.ownerPid, mark: after }) : toProbeGame(ctx, t, { mark: after, ignoreUrls: LOADKIT_PIN_URL }),
  });
  const settled = result.status === 'pass';
  if (got.length === 0) return { result, settled };
  const leak = `${got.length} presses reached the ${o.owner} while Steam's menu was open: ${got[0]}`;
  if (!settled) return { result: { ...result, detail: `${result.detail}; ${leak}` }, settled };
  return { result: await failed(ctx, id, leak, { since: openAt, mark, notes: got, timings: result.timings, model: o.model }), settled };
}

async function gameQuit(ctx: RunContext, t: Timing, spec: GameSpec, gamePid: number, lkPid: number): Promise<CheckResult> {
  const mark = await steamMark(ctx);
  await ctx.h.request('proc.kill', { pid: gamePid, signal: 'SIGTERM' });
  const { at } = await ctx.h.request<{ at: number }>('proc.exited', { pid: gamePid, timeoutMs: 15_000 }, 20_000);
  return handback(ctx, t, `handoff.gameQuit.${spec.id}`, {
    startAt: at, mark, what: `${spec.name} quit`, obs: toLoadkit(ctx, t, { pid: lkPid, mark }),
  });
}

/** After a game's checks went wrong: stop what it started and get Loadkit back in front (started again if it died or is stuck behind another window). */
async function recover(ctx: RunContext, t: Timing, spec: GameSpec, lk: Lk): Promise<void> {
  const patterns = [RUNNING_GAME_PROCESS, ...('process' in spec.front ? [spec.front.process] : [])];
  await stopAll(ctx.h, patterns).catch(() => {});
  if ((await find(ctx, LOADKIT_PROCESS)).includes(lk.pid)) {
    const front = await ctx.h.request('focus.wait', { pid: lk.pid, timeoutMs: t.focusMs }, t.focusMs + 5000).then(() => true, () => false);
    if (front) return;
    // Loadkit is behind something else and nothing can refocus it: quit it and start it again.
  }
  await stopAll(ctx.h, [LOADKIT_PROCESS]).catch(() => {});
  lk.pid = (await startLoadkit(ctx, t)).pid;
  await untilLoadkitTakesPresses(ctx, t);
}

// ---- Steam's menu over Loadkit, and quitting it --------------------------------------------------------------
async function menuOverLoadkit(ctx: RunContext, t: Timing, lk: Lk, results: CheckResult[], verified: SteamUiVerified): Promise<void> {
  const id = 'handoff.steamMenu.overLoadkit';
  if (ctx.steamModel === null) return void results.push(check(id, 'skipped', NO_STEAM_PAD));
  if (!verified.menu) return void results.push(check(id, 'skipped', STEAM_UI_UNVERIFIED));
  try {
    results.push((await steamMenu(ctx, t, id, { ownerPid: lk.pid, owner: 'Loadkit', model: ctx.steamModel })).result);
  } catch (e) {
    if (e instanceof ChannelNotReachableError) throw e;
    results.push(await failed(ctx, id, message(e), { since: recently(ctx), model: ctx.steamModel }));
  }
}

/** Loadkit's own menu, then Quit. With a Steam pad: Steam has the pad in 500 ms and the pin released before the window closed. */
async function quitLoadkit(ctx: RunContext, t: Timing, lk: Lk, results: CheckResult[], verified: SteamUiVerified): Promise<void> {
  const id = 'handoff.quitLoadkit';
  const model = ctx.steamModel;
  // The handback is probed with presses into Steam's home and the order is read from log lines nobody has checked on the device.
  if (model !== null && !verified.menu) return void results.push(check(id, 'skipped', STEAM_UI_UNVERIFIED));
  let capturing = false;
  try {
    const menuAt = await padPress(ctx, t, 'start');
    // Quit is the last of Settings' section list, and Right from the list always goes into the pane, so a raster scan never
    // gets down the list (seen on the device): reach the list's top, then step down it.
    await navigateTo(ctx, { route: 'settings', focusMatches: /^settings-nav-display$/ }, 30, { settleMs: t.settleMs, after: menuAt });
    await navigateTo(ctx, { route: 'settings', focusMatches: /^settings-nav-quit$/, list: SETTINGS_NAV_LIST }, SETTINGS_NAV_LIST.length, { settleMs: t.settleMs });
    const mark = await steamMark(ctx);
    if (model !== null) {
      await ctx.h.request('capture.start');
      capturing = true;
    }
    const quitAt = (await ctx.h.request<PadPressResult>('pad.press', { tag: ctx.tag, button: 'a' })).at;
    const { at } = await ctx.h.request<{ at: number }>('proc.exited', { pid: lk.pid, timeoutMs: 15_000 }, 20_000);
    if (model === null) return void results.push(check(id, 'skipped', NO_STEAM_PAD));

    const back = await handback(ctx, t, id, { startAt: at, mark, model, what: 'Loadkit quit', obs: toSteam(ctx, t) });
    const order = await releaseBeforeClose(ctx, mark, quitAt, at);
    if (order === null) results.push(back);
    else if (back.status !== 'pass') results.push({ ...back, detail: `${back.detail}; ${order}` });
    else results.push(await failed(ctx, id, order, { since: quitAt, mark, timings: back.timings, model }));
  } catch (e) {
    if (e instanceof ChannelNotReachableError) throw e;
    results.push(await failed(ctx, id, message(e), { since: recently(ctx), model }));
  } finally {
    if (capturing) await ctx.h.request('capture.stop').catch(() => {});
  }
}

/** null when Steam's log (and the channel) show the pin released before the window closed; else what is wrong. */
async function releaseBeforeClose(ctx: RunContext, mark: SteamLogMark, quitAt: number, exitAt: number): Promise<string | null> {
  const { lines } = await ctx.h.request<SteamLogSince>('steamlog.since', mark);
  const release = lines.findIndex((l) => RELEASE_LINE.test(l));
  const close = lines.findIndex((l) => CLOSE_LINE.test(l));
  const channel = ctx.h.channelLog().find((e) => e.t === 'steamInput' && e.action === 'release' && e.at >= quitAt);
  if (release < 0 && !channel) return 'the pin was never released';
  if (release >= 0 && close >= 0 && release > close) return `the pin was released after the window closed (Steam's log lines ${release + 1} and ${close + 1})`;
  if (channel && channel.at > exitAt) return `the pin was released ${channel.at - exitAt} ms after Loadkit exited`;
  if (close < 0 && !channel) return "Steam's log shows a release but no window close, and the channel saw none: the order cannot be checked";
  return null;
}
