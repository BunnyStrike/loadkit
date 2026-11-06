// A scripted fake of the whole device for the scenario tests: Steam, Loadkit (a few screens of
// focusables), games, a pad, the probe game's log, Steam's log and the test channel, all on one
// fake monotonic clock. It answers the helper's ops, so scenarios run unchanged and take no real time.
// Faults are switched on per test through `WorldOpts`. Nothing here touches a device.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestChannelEvent } from '../../../src/shared/test-channel';
import type { RunContext } from '../context';
import type { ProbeLogLine } from '../helper-client';
import type { Ssh } from '../ssh';
import { fakeHelper, type FakeHelper } from '../test-support';
import type { GameId } from './handoffs';
import { NAV_REPORT_MS } from './navigate';

export type WorldOpts = {
  /** Y opens Loadkit's search but no Steam keyboard: a device whose Steam does not open one. */
  noSteamKeyboard?: boolean;
  /** Games in Loadkit's library (default: all five). */
  library?: GameId[];
  /** How many A presses on the Store dropdown are acted on twice (it opens and closes at once), as a doubled press does. */
  storeDoubleOpens?: number;
  /** A Down onto the open Store list's last option is acted on twice, so it goes past it and leaves the list. */
  storeOverrun?: boolean;
  /** Shell commands (substring) whose ready check fails. */
  notReady?: string[];
  /** Loadkit acts on presses while this game is in front. */
  leakActedFor?: GameId[];
  /** Where focus lands when this game quits (default Loadkit). */
  quitLandsOn?: Partial<Record<GameId, 'steam'>>;
  /** Steam takes focus from this game on the first press it gets. */
  stealFocusFrom?: GameId[];
  /** While this game is in front, Loadkit's selection moves but it reports no acted press. */
  navOnlyLeakFor?: GameId[];
  /** While this game is in front, Steam runs a URL on the first press. */
  urlLeakFor?: GameId[];
  /** Loadkit pins Steam Input to itself (`steamInput pin`, logged by Steam as an ExecuteSteamURL) at its first press each time it takes focus. */
  pinsInput?: boolean;
  /** Loadkit pins Steam Input to itself at the first press after one of these games takes focus. */
  pinsOver?: GameId[];
  /** Steam shows Loadkit's own page after it goes, where Down moves once and Up moves back: other presses change no frame. */
  steamPageMovesOnce?: boolean;
  /** Steam acts on no press until this long after it takes focus. */
  steamTakesPadAfterMs?: number;
  /** Presses with Steam's menu open also reach what is under it (Loadkit or the probe game). */
  menuLeaksToOwner?: boolean;
  /** A game in front reports no held events and the channel says nothing. */
  silentGate?: boolean;
  /** Quitting Loadkit never releases the pin. */
  noRelease?: boolean;
  /** The Steam switcher never switches. */
  switchFails?: boolean;
  /** A real pad's acted press is reported on every pad press (it must never count). */
  realPadNoise?: boolean;
  noChannel?: boolean;
  /** The pin's release is logged after Loadkit's window closes. */
  releaseAfterClose?: boolean;
  /** The channel's events reach the runner this many real ms late (the relay over SSH, or a busy Loadkit). */
  channelLagMs?: number;
  /** Loadkit does not act on presses this long after it takes focus: a fresh one reports nothing, one getting focus back reports them held. */
  loadkitDelayMs?: number;
  steamModel?: string | null;
  steamModels?: string[];
  /** Models Loadkit mis-maps: `<model>:<button>` -> the intent it reports instead. */
  wrongIntent?: Record<string, string>;
  /** Buttons a model does not have (by model). */
  missingButtons?: Record<string, string[]>;
  /** Steam makes a virtual node for each pad, and every press is reported on both nodes. */
  steamNode?: boolean;
  /** The n-th acted press (1-based, across the run) is reported a second time, on the Steam node only (needs steamNode). */
  doubleAt?: number;
  /** Pads (by tag) whose presses are each reported acted twice. */
  doubleTags?: string[];
  /** Press-to-frame times: Loadkit's `frame` event after an acted press, and Steam's changed frame after a press. */
  loadkitFrameMs?: number;
  /** When the pixels of Loadkit's screen change after an acted press, if not together with its `frame` event (default: the same time). */
  loadkitPixelMs?: number;
  steamFrameMs?: number;
  noFrames?: boolean;
  /** A held direction repeats this often (after 400 ms); `repeatStuckMs` adds one more repeat that long after the release. */
  repeatEveryMs?: number;
  repeatStuckMs?: number;
  /** The helper's key-up comes this long after the hold was meant to end (reported as `upAt` when the press asks to `waitUp`). */
  upLagMs?: number;
  /** An unplugged pad's held direction keeps repeating (the hold is never cut). */
  stuckAfterUnplug?: boolean;
  /** SIGKILL of Loadkit's main process: the release watcher logs `forceinputappid/0` this long after (null: never; default 200). */
  killReleaseMs?: number | null;
  /** A real DualSense is attached; Loadkit lists it (`seen`) or does not (`unlisted`). */
  dualSense?: 'seen' | 'unlisted';
  /** Loadkit ignores this press (nothing acted, no nav): called with the button and how many times it has been pressed so far (1-based). */
  dropPress?: (button: string, nth: number) => boolean;
  /** Settings is reported with no focus, or with the focus of the screen it replaced (never re-reported). */
  settingsFocus?: 'null' | 'stale';
  /** Settings opens with the Quit item focused. */
  settingsOnQuit?: boolean;
  /** `b` no longer leaves Settings. */
  backStuck?: boolean;
  /** The frame event after the n-th acted press (1-based across the run) is never reported. */
  dropFrameAt?: number;
  /** A stray `frame` event 1 ms after every press, before Loadkit has acted on it. */
  strayFrame?: boolean;
  /** Steam's home does not change after these presses (0-based index into the presses it got), or after any; the capture then honours its timeout. */
  steamDropFrame?: number[] | 'all';
  /** A pad plugged in again after being unplugged ignores its first n presses. */
  swallowAfterReplug?: number;
  /** Loadkit never reports `devices`. */
  noDevicesEvents?: boolean;
  /** A game in front reports no press events, only other traffic (a gate event). */
  gateNoiseOnly?: boolean;
  /** The run's `--only` entries, as the runner hands them to a scenario. */
  only?: string[];
  /** This Loadkit has no launch lock: its hello lists no features and it launches whatever the no-launch file says. */
  noLaunchLock?: boolean;
  /** The lock is advertised but does not hold: Loadkit launches although the no-launch file exists. */
  lockBroken?: boolean;
  /** A launch starts the game but Steam logs no URL for it (a game Loadkit starts itself). */
  silentLaunch?: boolean;
  /** The launched game's process matches no game pattern (so only the focus can show it). */
  hiddenProc?: boolean;
  /** The n-th suite press (1-based, across the run) that reaches Loadkit makes it launch this game, whatever the button. */
  strayLaunch?: { at: number; game: GameId };
  /** Confirm on Home's Resume tile (the focused tile after Loadkit starts) launches this game. */
  resume?: GameId;
  /** `<model>:<button>` -> the button Loadkit really acts on: a pad whose face buttons are mapped wrong. */
  behavesAs?: Record<string, string>;
  /** Called on every suite press, before it is delivered: `probe` is true for a handback probe's press (one sent for a given time). A test uses it to have a real pad pressed (`world.realPress()`) during a window. */
  onPress?: (info: { n: number; button: string; probe: boolean }, world: World) => void;
};

type Front = { kind: 'steam' } | { kind: 'loadkit' } | { kind: 'game'; id: GameId } | { kind: 'menu'; under: 'loadkit' | GameId };
type Proc = { cmd: string; alive: boolean; exitAt?: number; game?: GameId };
type Screen = { rows: string[][]; at: [number, number] };

// Tiles have Norigin's automatic keys and are told apart by the label (badge, then name, then chips), as in Loadkit.
const GAME_INFO: Record<GameId, { key: string; label: string; app: number; cmd: string; pid: number }> = {
  halflife: { key: 'sn:focusable-item-11', label: 'SteamHalf-Life Installed Steam', app: 70, cmd: 'reaper SteamLaunch AppId=70 -- hl2_linux -game hl', pid: 700 },
  theyhunger: { key: 'sn:focusable-item-12', label: 'ModThey Hunger Needs Half-Life', app: 70, cmd: 'reaper SteamLaunch AppId=70 -- hl2_linux -game Hunger', pid: 710 },
  alanwake: { key: 'sn:focusable-item-13', label: 'EpicAlan Wake Remastered Installed Epic', app: 0, cmd: 'heroic AlanWakeRemastered', pid: 720 },
  probe: { key: 'sn:focusable-item-14', label: 'ManualLoadkit probe game Installed Manual', app: 0, cmd: 'python3 -I /tmp/loadkit-device-suite/probe_game.py --log /tmp/loadkit-device-suite/probe.log', pid: 730 },
  kiosk: { key: 'sn:focusable-item-15', label: 'Web appKiosk Utility', app: 0, cmd: 'flatpak run com.google.Chrome --kiosk https://example.test', pid: 740 },
};
/** Each game's store, for the Games filter bar (Games.tsx); a mod's store is 'mod'. */
const STORE_OF: Record<GameId, string> = { halflife: 'steam', theyhunger: 'mod', alanwake: 'epic', probe: 'manual', kiosk: 'manual' };
const STORE_OPTIONS = ['all', 'steam', 'epic', 'gog', 'battlenet', 'manual'];
const FILTER_ROW = ['games-bar::kind::all', 'games-bar::kind::games', 'games-bar::kind::mods', 'games-bar::store'];
const STEAM_PID = 900;
const TABS = ['library', 'games', 'apps', 'guides'];
const TAB_OF: Record<string, string> = { 'game-details': 'games', detail: 'apps', settings: 'settings' };
const INTENT: Record<string, string> = { a: 'confirm', b: 'back', x: 'altAction', y: 'search', rb: 'tabNext', lb: 'tabPrev', start: 'menu' };
const ALL_BUTTONS = ['a', 'b', 'x', 'y', 'lb', 'rb', 'back', 'start', 'guide', 'up', 'down', 'left', 'right'];
export const PAD_NODE = '/dev/input/event99';
export const REAL_PAD_NODE = '/dev/input/event12';
export const REAL_PAD_NAME = 'Sony Interactive Entertainment DualSense Wireless Controller';
/** Pad n's nodes: the first is event99 (and event150 for Steam), later ones count down. */
const rawNodeOf = (n: number) => (n === 0 ? PAD_NODE : `/dev/input/event${99 - n}`);
const steamNodeOf = (n: number) => `/dev/input/event${150 + n}`;
type Pad = { tag: string; model: string; index: number; rawNode: string; steamNode: string | null; swallow: number };
const MOD_PLAY = 'managed-mod-play-5288609';
const BUTTON_LABELS: Record<string, string> = { 'game-details::play': 'Play', [MOD_PLAY]: 'Play They Hunger', 'detail::launch': 'Launch', 'settings-nav-quit': 'Quit Loadkit' };

export class World {
  now = 1_000_000;
  front: Front = { kind: 'steam' };
  focusSince = 1_000_000;
  channel: TestChannelEvent[] = [];
  probeLog: ProbeLogLine[] = [];
  steamLines: string[] = [];
  procs = new Map<number, Proc>();
  /** Every suite press, with what Loadkit had selected when it arrived (`focus`, `label`). */
  presses: { button: string; at: number; route: string; focus: string | null; label: string | null }[] = [];
  private buttonCounts = new Map<string, number>();
  private everPlugged = new Set<string>();
  steamPresses: number[] = [];
  private steamScrolled = false;
  /** Times the capture of Loadkit's screen changes (after the presses it acted on). */
  loadkitPixels: number[] = [];
  /** When real pads' buttons went down (the helper's live watch, `realpads.lastButtonAt`). */
  realPresses: number[] = [];
  private pressCount = 0;
  pads = new Map<string, Pad>();
  private padCount = 0;
  private actedCount = 0;
  private holds: { tag: string; events: TestChannelEvent[] }[] = [];
  get plugged() { return this.pads.size > 0; }
  shots: string[] = [];
  /** The no-launch file exists (the helper's `nolaunch.set` / `nolaunch.clear`), and every change to it with the number of suite presses sent so far. */
  noLaunch = false;
  lockOps: { op: 'set' | 'clear'; presses: number }[] = [];
  /** Every game that was started, in order. */
  launched: GameId[] = [];
  private prev: Front = { kind: 'steam' };
  private route = 'library';
  private pos: [number, number] = [0, 0];
  private detailGame: GameId | null = null;
  /** The Games filter bar: session-only in Loadkit, so a new Loadkit starts with it cleared. */
  private filter = { kind: 'all', store: 'all', storeOpen: false };
  private storeDoubled = 0;
  private lkPid = 0;
  private launches = 0;

  constructor(readonly opts: WorldOpts = {}) {}

  private get library(): GameId[] {
    return this.opts.library ?? ['halflife', 'theyhunger', 'alanwake', 'probe', 'kiosk'];
  }
  private screen(route = this.route): Screen {
    const bar = ['topbar::search', 'topbar::settings'];
    const tiles = (ids: GameId[]) => ids.filter((g) => this.library.includes(g)).map((g) => GAME_INFO[g].key);
    switch (route) {
      case 'games': {
        const f = this.filter;
        // The open list's options; a press past either end leaves it, which closes it (FilterSelect's onLeave), as on the device.
        if (f.storeOpen) return { rows: STORE_OPTIONS.map((o) => [`games-bar::store::opt::${o}`]), at: [STORE_OPTIONS.indexOf(f.store), 0] };
        const shown = (['halflife', 'theyhunger', 'alanwake', 'probe'] as GameId[]).filter((g) =>
          (f.kind === 'all' || (STORE_OF[g] === 'mod') === (f.kind === 'mods')) && (f.store === 'all' || STORE_OF[g] === f.store));
        const grid = tiles(shown);
        // The bar wraps: Sort and info (and Clear, while a filter is on) sit on a second line above the grid, as on the device.
        const second = ['games-bar::sort', 'games-bar::info'];
        return { rows: grid.length > 0 ? [bar, FILTER_ROW, second, grid] : [bar, FILTER_ROW, second], at: grid.length > 0 ? [3, 0] : [1, 0] };
      }
      case 'apps': return { rows: [bar, tiles(['kiosk'])], at: [1, 0] };
      // A mod's page has its own Play ("Play They Hunger", ModManagement.tsx), keyed by the installation, as on the device.
      case 'game-details': return { rows: [['game-details::back'], [this.detailGame === 'theyhunger' ? MOD_PLAY : 'game-details::play']], at: [0, 0] };
      case 'detail': return { rows: [['detail::launch']], at: [0, 0] };
      // The section list with its pane to the right of the first entry, as on the device: a raster scan along the top row goes
      // into the pane, and only Down from the list reaches Quit.
      case 'settings': {
        const list = ['display', 'storage', 'updates', 'privacy', 'beta', 'device', 'quit'].map((id) => [`settings-nav-${id}`]);
        list[0]!.push('settings-layout-auto', 'settings-layout-tv');
        return { rows: list, at: this.opts.settingsOnQuit ? [list.length - 1, 0] : [0, 0] };
      }
      default: return { rows: [bar, ['shelf-recent::tile']], at: [1, 0] };
    }
  }
  private focusKey = () => this.screen().rows[this.pos[0]]?.[this.pos[1]] ?? null;
  private emit(e: TestChannelEvent) {
    if (e.t === 'nav' && this.navHeld) {
      this.navHeld.went = e;
      return;
    }
    if (e.t === 'nav') this.lastNav = e;
    const lag = this.opts.channelLagMs;
    if (lag === undefined) this.channel.push(e);
    else setTimeout(() => this.channel.push(e), lag);
  }
  private lastNav: Extract<TestChannelEvent, { t: 'nav' }> | null = null;
  /** While a press is being handled: where it took the selection, reported only once the press settles. */
  private navHeld: { went: Extract<TestChannelEvent, { t: 'nav' }> | null } | null = null;
  private labelOf = (key: string): string | null => BUTTON_LABELS[key] ?? Object.values(GAME_INFO).find((g) => g.key === key)?.label ?? null;
  private nav(at: number) {
    const key = this.focusKey();
    const label = key === null ? undefined : this.labelOf(key) ?? undefined;
    this.emit({ t: 'nav', at, route: this.route, focus: key, ring: true, ...(label ? { label } : {}) });
  }
  private goto(route: string, at: number) {
    const before = this.focusKey();
    this.route = route;
    this.pos = [...this.screen().at];
    if (route === 'settings' && this.opts.settingsFocus) {
      this.emit({ t: 'nav', at, route, focus: this.opts.settingsFocus === 'null' ? null : before, ring: true });
      return;
    }
    this.nav(at);
  }

  // ---- processes and focus
  private spawn(cmd: string, game?: GameId, pid?: number): number {
    const p = pid ?? 1000 + this.procs.size;
    this.procs.set(p, { cmd, alive: true, game });
    return p;
  }
  private setFront(front: Front, at: number) {
    this.prev = this.front;
    this.front = front;
    this.focusSince = at;
    if (front.kind === 'loadkit' && this.opts.pinsInput) this.pinPending = true;
    if (front.kind === 'game' && this.opts.pinsOver?.includes(front.id)) this.pinPending = true;
  }
  private pinPending = false;
  /** This Loadkit has acted on a press since it started. */
  private lkTookPress = false;
  private pin(at: number) {
    this.steamLines.push(`${at} ExecuteSteamURL steam://forceinputappid/3219050300`);
  }
  /** Focus moves after `focusSince`: before it, the previous owner still has it. */
  private effective(at = this.now): Front {
    return at >= this.focusSince ? this.front : this.prev;
  }
  private info(f: Front = this.effective()): { window: number; app: number; pid: number } {
    if (f.kind === 'loadkit') return { window: 0x10, app: this.steamKeyboard ? 769 : 3219050300, pid: this.lkPid };
    if (f.kind === 'game') return { window: 0x20, app: GAME_INFO[f.id].app, pid: GAME_INFO[f.id].pid };
    // Steam's menu keeps the window and pid under it in focus; only the focused app is Steam's UI.
    if (f.kind === 'menu') return { ...this.info(f.under === 'loadkit' ? { kind: 'loadkit' } : { kind: 'game', id: f.under }), app: 769 };
    return { window: 0x30, app: 769, pid: STEAM_PID };
  }
  /** Loadkit's launch: refused (and reported) while the lock holds. */
  private launch(id: GameId, at: number) {
    if (this.noLaunch && !this.opts.noLaunchLock && !this.opts.lockBroken) {
      this.emit({ t: 'launchBlocked', at: at + 1, what: `steam:${GAME_INFO[id].app}` });
      return;
    }
    this.launchGame(id, at);
  }
  private launchGame(id: GameId, at: number) {
    this.launched.push(id);
    this.spawn(this.opts.hiddenProc ? 'hl2_linux -game hl' : GAME_INFO[id].cmd, id, GAME_INFO[id].pid);
    if (!this.opts.silentLaunch) this.steamLines.push(`${at} ExecuteSteamURL steam://rungameid/${GAME_INFO[id].app}`);
    this.setFront({ kind: 'game', id }, at + 600);
  }
  private quit(pid: number, at: number, signal = 'SIGTERM') {
    const p = this.procs.get(pid);
    if (!p || !p.alive) throw new Error(`no such process ${pid}`);
    p.alive = false;
    p.exitAt = at + 30;
    if (this.front.kind === 'game' && GAME_INFO[this.front.id].pid === pid) {
      const lands = this.opts.quitLandsOn?.[this.front.id] === 'steam' ? { kind: 'steam' as const } : { kind: 'loadkit' as const };
      this.setFront(lands, at + 80);
    }
    if (pid === this.lkPid) {
      const reaper = this.procs.get(pid + 1000);
      if (reaper) reaper.alive = false;
      if (this.front.kind === 'loadkit') this.setFront({ kind: 'steam' }, at + 150);
      const release = this.opts.killReleaseMs === undefined ? 200 : this.opts.killReleaseMs;
      if (signal === 'SIGKILL' && release !== null) this.steamLines.push(`${at + release} ExecuteSteamURL steam://forceinputappid/0`);
    }
  }

  // ---- the pad
  /** A real pad's button goes down: the helper's watch records it and the probe game, which cannot tell it from the suite's pad, logs it. */
  realPress(at = this.now + 1) {
    this.realPresses.push(at);
    this.probeLog.push({ at: at + 2, button: 'dpup', instance: 2, name: REAL_PAD_NAME, vendor: 0x54c, product: 0xce6 });
  }
  press(button: string, requested?: number, tag?: string, holdMs?: number): number {
    const pad = this.padFor(tag);
    const at = Math.max(this.now, requested ?? this.now);
    this.now = at;
    this.pressCount++;
    this.opts.onPress?.({ n: this.pressCount, button, probe: requested !== undefined }, this);
    const focus = this.focusKey();
    this.presses.push({ button, at, route: this.route, focus, label: focus === null ? null : this.labelOf(focus) });
    const nth = (this.buttonCounts.get(button) ?? 0) + 1;
    this.buttonCounts.set(button, nth);
    const dropped = this.opts.dropPress?.(button, nth) === true || pad.swallow-- > 0;
    const f = this.effective(at);
    if (this.opts.realPadNoise) this.emit({ t: 'press', at: at + 1, path: 'evdev', intent: 'down', fate: 'acted', node: REAL_PAD_NODE });
    this.hold = holdMs === undefined ? null : { tag: pad.tag, holdMs };
    if (button === 'guide' && (f.kind === 'loadkit' || f.kind === 'game')) {
      this.setFront({ kind: 'menu', under: f.kind === 'loadkit' ? 'loadkit' : f.id }, at + 80);
    } else if (f.kind === 'menu') {
      if (this.opts.menuLeaksToOwner) {
        if (f.under === 'loadkit') this.loadkitPress(button, at, pad);
        else if (f.under === 'probe') this.probeLog.push({ at: at + 4, button: `dpad_${button}`, instance: 1 });
      }
      // Only Guide closes it (B goes to the window under it, as `menuLeaksToOwner` shows).
      if (button === 'guide') this.setFront(f.under === 'loadkit' ? { kind: 'loadkit' } : { kind: 'game', id: f.under }, at + 120);
      if (button === 'a' && !this.opts.switchFails) this.setFront(f.under === 'loadkit' ? { kind: 'game', id: this.runningGame()! } : { kind: 'loadkit' }, at + 150);
    } else if (f.kind === 'steam') {
      if (at < this.focusSince + (this.opts.steamTakesPadAfterMs ?? 0)) {
        // Steam has not taken the pad yet: nothing moves.
      } else if (!this.opts.steamPageMovesOnce) this.steamPresses.push(at);
      else if ((button === 'down' && !this.steamScrolled) || (button === 'up' && this.steamScrolled)) {
        this.steamScrolled = button === 'down';
        this.steamPresses.push(at);
      }
    } else if (f.kind === 'loadkit' && this.steamKeyboard) {
      // The pad belongs to Steam's keyboard: B closes it, and Loadkit only reports holding the press.
      if (button === 'b') this.steamKeyboard = false;
      this.emit({ t: 'press', at: at + 2, path: 'evdev', intent: (INTENT[button] ?? button) as never, fate: 'held', node: this.nodeOf(pad) });
    } else if (f.kind === 'loadkit') {
      if (!dropped && this.procs.get(this.lkPid)?.alive && at >= this.focusSince + (this.opts.loadkitDelayMs ?? 40)) {
        // Y opens the search box and, through SteamOS's input module, Steam's keyboard. Closing the box opens the keyboard again.
        if (button === 'y' && !this.opts.noSteamKeyboard) {
          this.searchOpen = true;
          this.steamKeyboard = true;
        } else if (button === 'b' && this.searchOpen) {
          this.searchOpen = false;
          this.steamKeyboard = true;
        }
        if (this.pinPending) this.pin(at);
        this.pinPending = false;
        if (this.opts.strayLaunch?.at === this.pressCount) this.launch(this.opts.strayLaunch.game, at);
        this.loadkitPress(button, at, pad);
        this.lkTookPress = true;
      } else if (!dropped && this.procs.get(this.lkPid)?.alive && this.lkTookPress) {
        // Focus just came back to a Loadkit that was taking presses: its game gate still holds them, and says so. A Loadkit just
        // started reports nothing for its first presses (its input is not up yet), as on the device.
        this.emit({ t: 'press', at: at + 2, path: 'evdev', intent: (INTENT[button] ?? button) as never, fate: 'held', node: this.nodeOf(pad) });
      }
    } else if (this.procs.get(GAME_INFO[f.id].pid)?.alive) {
      this.gamePress(f.id, button, at, pad);
    }
    this.hold = null;
    this.now = at + (requested === undefined ? 120 : 10); // the scenario's pause between presses; a probe press is followed soon by the next
    return at;
  }
  private hold: { tag: string; holdMs: number } | null = null;
  private steamKeyboard = false;
  private searchOpen = false;
  private padFor(tag = 'suite'): Pad {
    const pad = this.pads.get(tag);
    if (!pad) throw new Error(`no fake pad ${tag} is plugged in`);
    return pad;
  }
  private nodeOf = (pad: Pad) => [pad.rawNode, ...(pad.steamNode ? [pad.steamNode] : [])].sort().join(',');

  private gamePress(id: GameId, button: string, at: number, pad: Pad) {
    if (this.pinPending) this.pin(at);
    this.pinPending = false;
    if (this.opts.stealFocusFrom?.includes(id)) this.setFront({ kind: 'steam' }, at + 20);
    if (id === 'probe') this.probeLog.push({ at: at + 4, button: `dpad_${button}`, instance: 1 });
    if (this.opts.urlLeakFor?.includes(id) && !this.steamLines.some((l) => l.includes('rungameid/999'))) this.steamLines.push(`${at} ExecuteSteamURL steam://rungameid/999`);
    if (this.opts.navOnlyLeakFor?.includes(id)) {
      const rows = this.screen().rows;
      this.pos = [0, 0];
      this.emit({ t: 'nav', at: at + 3, route: this.route, focus: rows[0]?.[0] ?? null, ring: true });
    }
    if (this.opts.leakActedFor?.includes(id)) this.loadkitPress(button, at, pad);
    else if (this.opts.gateNoiseOnly) this.emit({ t: 'gate', at: at + 2, suspended: true, via: 'gamescope' });
    else if (!this.opts.silentGate) for (const path of ['chromium', 'evdev'] as const) this.emit({ t: 'press', at: at + 2, path, intent: button as never, fate: 'held', node: this.nodeOf(pad) });
  }
  private runningGame = () => [...this.procs.values()].find((p) => p.alive && p.game)?.game;

  private loadkitPress(pressed: string, at: number, pad: Pad) {
    // A pad mapped wrong: Loadkit acts on another button than the one pressed (and reports that one's intent).
    const button = this.opts.behavesAs?.[`${pad.model}:${pressed}`] ?? pressed;
    const intent = (this.opts.wrongIntent?.[`${pad.model}:${pressed}`] ?? INTENT[button] ?? button) as never;
    const acted = (when: number, node = this.nodeOf(pad)): TestChannelEvent => ({ t: 'press', at: when, path: 'evdev', intent, fate: 'acted', node });
    this.emit(acted(at + 3));
    this.actedCount++;
    if (this.opts.doubleAt === this.actedCount && pad.steamNode) this.emit(acted(at + 4, pad.steamNode));
    if (this.opts.doubleTags?.includes(pad.tag)) this.emit(acted(at + 5));
    if (this.opts.strayFrame) this.emit({ t: 'frame', at: at + 1, rendererAt: 0 });
    if (!this.opts.noFrames && this.opts.dropFrameAt !== this.actedCount) {
      this.emit({ t: 'frame', at: at + (this.opts.loadkitFrameMs ?? 12), rendererAt: 0 });
      // What gamescope's capture would see change on the screen.
      this.loadkitPixels.push(at + (this.opts.loadkitPixelMs ?? this.opts.loadkitFrameMs ?? 12));
    }
    if (this.hold) this.holdRepeats(button, at, pad, acted);
    // As on the device (navTrace): the report at the press names the selection it started from; where it went comes once it settles.
    const started = this.lastNav;
    this.navHeld = { went: null };
    try {
      this.loadkitMove(button, at);
    } finally {
      const { went } = this.navHeld;
      this.navHeld = null;
      if (started) this.emit({ ...started, at: at + 4 });
      const settled = went ?? started;
      if (settled) this.emit({ ...settled, at: at + 3 + NAV_REPORT_MS });
    }
  }
  private loadkitMove(button: string, at: number) {
    const rows = this.screen().rows;
    const [r, c] = this.pos;
    const at4 = at + 4;
    const move = (nr: number, nc: number) => {
      if (this.route === 'games' && this.filter.storeOpen && !rows[nr]) {
        // Leaving the list only closes it; the selection goes where the D-pad went (FilterSelect's onLeave), as on the device:
        // up to the Store button, down to the line below it.
        this.filter.storeOpen = false;
        this.pos = nr < 0 ? [1, FILTER_ROW.indexOf('games-bar::store')] : [2, 0];
        return this.nav(at4);
      }
      if (rows[nr]) this.pos = [nr, Math.min(nc, rows[nr]!.length - 1)];
      this.nav(at4);
    };
    if (button === 'up') move(r - 1, c);
    else if (button === 'down') move(this.route === 'games' && this.filter.storeOpen && this.opts.storeOverrun && r + 2 === rows.length ? r + 2 : r + 1, c);
    else if (button === 'left') move(r, Math.max(0, c - 1));
    else if (button === 'right') move(r, Math.min(c + 1, rows[r]!.length - 1));
    // On a game's or an app's details page the bumper moves between that page's own tabs (Overview, Mods), as on the device.
    else if ((button === 'rb' || button === 'lb') && (this.route === 'game-details' || this.route === 'detail')) this.nav(at4);
    else if (button === 'rb' || button === 'lb') {
      const tab = TAB_OF[this.route] ?? this.route;
      const i = TABS.indexOf(tab);
      this.goto(TABS[((i === -1 ? 0 : i) + (button === 'rb' ? 1 : -1) + TABS.length) % TABS.length]!, at4);
    } else if (button === 'start') this.goto(this.route === 'settings' ? 'library' : 'settings', at4);
    else if (button === 'a') this.confirm(at4);
    else if (button === 'b' && this.route === 'settings' && !this.opts.backStuck) this.goto('library', at4);
    else if (button === 'b' && (this.route === 'game-details' || this.route === 'detail')) this.goto(TAB_OF[this.route]!, at4);
    else this.nav(at4);
  }
  /** A held direction: repeats from 400 ms, then every `repeatEveryMs`, until the hold ends. */
  private holdRepeats(button: string, at: number, pad: Pad, acted: (when: number) => TestChannelEvent) {
    if (!['up', 'down', 'left', 'right'].includes(button)) return;
    const events: TestChannelEvent[] = [];
    const every = this.opts.repeatEveryMs ?? 120;
    for (let t = at + 400; t <= at + this.hold!.holdMs; t += every) events.push(acted(t + 3));
    if (this.opts.repeatStuckMs) events.push(acted(at + this.hold!.holdMs + this.opts.repeatStuckMs));
    this.channel.push(...events);
    this.holds.push({ tag: pad.tag, events });
  }
  private emitDevices(at: number) {
    if (this.opts.noDevicesEvents || !this.procs.get(this.lkPid)?.alive || !this.channelOpen) return;
    const dev = (path: string, name: string) => ({ path, name, vendor: '045e', product: '028e' });
    const pads = [...this.pads.values()].flatMap((p) => [dev(p.rawNode, `fake ${p.model}`), ...(p.steamNode ? [dev(p.steamNode, 'Microsoft X-Box 360 pad')] : [])]);
    if (this.opts.dualSense === 'seen') pads.push(dev(REAL_PAD_NODE, REAL_PAD_NAME));
    this.emit({ t: 'devices', at, devices: pads });
  }
  private channelOpen = false;

  private confirm(at: number) {
    const key = this.focusKey();
    if (key?.startsWith('games-bar::kind::')) {
      this.filter.kind = key.slice('games-bar::kind::'.length);
      return this.nav(at);
    }
    if (key === 'games-bar::store') {
      if ((this.opts.storeDoubleOpens ?? 0) > this.storeDoubled) {
        this.storeDoubled++;
        return this.nav(at);
      }
      this.filter.storeOpen = true;
      this.pos = [...this.screen().at];
      return this.nav(at);
    }
    if (key?.startsWith('games-bar::store::opt::')) {
      this.filter = { ...this.filter, store: key.slice('games-bar::store::opt::'.length), storeOpen: false };
      this.pos = [1, FILTER_ROW.indexOf('games-bar::store')];
      return this.nav(at);
    }
    const game = (Object.keys(GAME_INFO) as GameId[]).find((g) => GAME_INFO[g].key === key);
    if (game && this.route === 'apps') return this.goto('detail', at);
    if (game) {
      this.detailGame = game;
      return this.goto('game-details', at);
    }
    if ((key === 'game-details::play' || key === MOD_PLAY) && this.detailGame) return this.launch(this.detailGame, at);
    if (key === 'detail::launch') return this.launch('kiosk', at);
    if (key === 'shelf-recent::tile' && this.opts.resume) return this.launch(this.opts.resume, at);
    if (key === 'settings-nav-quit') {
      const release = `${at} ExecuteSteamURL steam://forceinputappid/0`;
      const close = `${at + 90} Game process removed: AppID 3219050300 "reaper SteamLaunch AppId=3219050300 -- Loadkit.AppImage", ProcID 1`;
      if (this.opts.noRelease) this.steamLines.push(close);
      else {
        this.steamLines.push(...(this.opts.releaseAfterClose ? [close, release] : [release, close]));
        this.emit({ t: 'steamInput', at: at + (this.opts.releaseAfterClose ? 95 : 10), action: 'release', appId: '3219050300', ok: true });
      }
      this.quit(this.lkPid, at + 70);
    }
  }

  // ---- helper ops
  ops(): Record<string, (a: Record<string, unknown>) => unknown> {
    return {
      'pad.plug': (a) => {
        const tag = String(a.tag);
        const old = this.pads.get(tag);
        const index = old?.index ?? this.padCount++;
        const pad: Pad = { tag, model: String(a.model), index, rawNode: rawNodeOf(index), steamNode: this.opts.steamNode ? steamNodeOf(index) : null, swallow: this.everPlugged.has(tag) ? this.opts.swallowAfterReplug ?? 0 : 0 };
        this.everPlugged.add(tag);
        this.pads.set(tag, pad);
        this.emitDevices(this.now + 50);
        return { tag, rawNode: pad.rawNode, steamNode: pad.steamNode };
      },
      'pad.unplug': (a) => {
        const tag = String(a.tag);
        this.pads.delete(tag);
        // A held direction ends with the pad, unless the fault is a latch.
        if (!this.opts.stuckAfterUnplug) for (const h of this.holds.filter((h) => h.tag === tag)) this.channel = this.channel.filter((e) => !h.events.includes(e) || e.at <= this.now);
        this.emitDevices(this.now + 10);
        return { at: this.now };
      },
      'pad.buttons': (a) => ({ buttons: ALL_BUTTONS.filter((b) => !this.opts.missingButtons?.[this.padFor(String(a.tag)).model]?.includes(b)) }),
      'pad.press': (a) => {
        const at = this.press(String(a.button), a.at as number | undefined, String(a.tag), a.holdMs as number | undefined);
        if (a.waitUp !== true) return { at };
        // The helper's answer comes after the key-up, so the world's clock is there too.
        const upAt = at + (typeof a.holdMs === 'number' ? a.holdMs : 40) + (this.opts.upLagMs ?? 0);
        this.now = Math.max(this.now, upAt);
        return { at, upAt };
      },
      'focus.read': () => ((this.now += 20), this.info()), // each look is a poll, 20 ms apart
      'focus.watch': () => ({ watching: true }),
      'focus.unwatch': () => ({ watching: false }),
      // Who had focus at a time, from the world's own timeline (the real helper answers from its watch's history).
      'focus.at': (a) => ({ ...this.info(this.effective(Number(a.at))), live: false }),
      'focus.wait': (a) => {
        const i = this.info(this.front);
        const ok = (a.pid !== undefined && a.pid === i.pid) || (a.app !== undefined && a.app === i.app);
        if (!ok) throw new Error(`focus.wait timed out (focus is pid ${i.pid})`);
        this.now = Math.max(this.now, this.focusSince);
        return { ...i, at: this.focusSince };
      },
      'proc.find': (a) => {
        const re = new RegExp(String(a.pattern));
        return { pids: [...this.procs].filter(([, p]) => p.alive && re.test(p.cmd)).map(([pid]) => pid) };
      },
      'proc.kill': (a) => {
        const at = this.now;
        this.quit(Number(a.pid), at, String(a.signal));
        return { at };
      },
      'proc.exited': (a) => ({ at: this.procs.get(Number(a.pid))?.exitAt ?? this.now }),
      'steam.url': (a) => {
        if ([...this.procs.values()].some((p) => p.alive && /Loadkit-/.test(p.cmd))) throw new Error('Loadkit is already running');
        this.steamLines.push(`${this.now} ExecuteSteamURL ${a.url}`);
        this.lkPid = this.spawn('/home/deck/Applications/Loadkit-0.1.0-suite-abc.AppImage --user-data-dir=/home/deck/.config/@novalite/loadkit-desktop', undefined, 500 + this.launches++);
        this.procs.set(this.lkPid + 1000, { cmd: 'reaper SteamLaunch AppId=3219050300 -- /home/deck/Loadkit-0.1.0.AppImage', alive: true });
        this.channelOpen = false;
        this.lkTookPress = false;
        this.now += 1500;
        this.setFront({ kind: 'loadkit' }, this.now);
        this.route = 'library';
        this.filter = { kind: 'all', store: 'all', storeOpen: false };
        this.pos = [...this.screen().at];
        return {};
      },
      'channel.connect': () => {
        if (this.opts.noChannel) throw new Error('test channel not reachable');
        const hello = { t: 'hello' as const, at: this.now, pid: this.lkPid, version: '0.1.0', ...(this.opts.noLaunchLock ? {} : { features: ['launchLock'] }) };
        this.channel.push(hello);
        this.channelOpen = true;
        this.emitDevices(this.now + 5);
        return { hello };
      },
      'nolaunch.set': () => ((this.noLaunch = true), this.lockOps.push({ op: 'set', presses: this.pressCount }), {}),
      'nolaunch.clear': () => ((this.noLaunch = false), this.lockOps.push({ op: 'clear', presses: this.pressCount }), {}),
      'steamlog.mark': () => ({ mark: this.steamLines.length }),
      'steamlog.waitFor': (a) => {
        const re = new RegExp(String(a.pattern), 'i');
        const line = this.steamLines.slice(Number(a.mark)).find((l) => re.test(l));
        return { at: line === undefined ? null : Number(line.split(' ')[0]) };
      },
      'realpads.list': () => (this.opts.dualSense
        ? [{ node: REAL_PAD_NODE, name: REAL_PAD_NAME, uniq: 'aa:bb:cc' }, { node: '/dev/input/event13', name: `${REAL_PAD_NAME} Touchpad`, uniq: 'aa:bb:cc' }]
        : []),
      'steamlog.since': (a) => {
        const lines = this.steamLines.slice(Number(a.mark));
        return { lines, urls: lines.filter((l) => l.includes('ExecuteSteamURL')).map((l) => l.split('ExecuteSteamURL ')[1]!), appErrors: [] };
      },
      'probe.log': () => ({ lines: [...this.probeLog] }),
      'clock.now': () => ({ at: this.now }),
      'realpads.lastButtonAt': () => ({ at: this.realPresses.length > 0 ? Math.max(...this.realPresses) : null, watching: 1 }),
      'capture.start': () => ({}),
      'capture.stop': () => ({}),
      'capture.firstChange': (a) => {
        const frame = this.opts.steamFrameMs ?? 30;
        const drop = this.opts.steamDropFrame;
        const limit = Number(a.afterAt) + Number(a.timeoutMs);
        const press = drop === 'all' ? undefined : this.steamPresses.find((at, i) => !drop?.includes(i) && at + frame >= Number(a.afterAt) && at + frame <= limit);
        const lk = this.loadkitPixels.find((c) => c >= Number(a.afterAt) && c <= Number(a.afterAt) + Number(a.timeoutMs));
        const hits = [...(press === undefined ? [] : [press + frame]), ...(lk === undefined ? [] : [lk])];
        return hits.length === 0 ? { at: null } : { at: Math.min(...hits) };
      },
      screenshot: (a) => (this.shots.push(String(a.path)), { path: a.path }),
    };
  }

  helper(): FakeHelper {
    const h = fakeHelper(this.ops());
    h.channelLog = () => [...this.channel];
    return h;
  }

  ssh(): Ssh {
    return {
      exec: async (cmd) => {
        if (cmd.startsWith('base64 ')) return { code: 0, stdout: Buffer.from('PNG').toString('base64'), stderr: '' };
        if (this.opts.notReady?.some((s) => cmd.includes(s))) return { code: 1, stdout: '', stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      },
      copy: async () => {},
      spawn: (): ChildProcessWithoutNullStreams => {
        throw new Error('not used');
      },
    };
  }

  context(): RunContext {
    return {
      h: this.helper(), ssh: this.ssh(), tag: 'suite', steamModel: this.opts.steamModel === undefined ? 'xbox360' : this.opts.steamModel, steamModels: this.opts.steamModels,
      knownFailures: [], previousFlaky: [], artifactsDir: mkdtempSync(join(tmpdir(), 'device-suite-world-')),
      realPads: this.opts.realPadNoise || this.opts.dualSense ? [{ node: REAL_PAD_NODE, name: REAL_PAD_NAME, uniq: 'aa:bb' }] : [],
      extras: {},
      only: this.opts.only,
    };
  }
  alive(): number[] {
    return [...this.procs].filter(([, p]) => p.alive).map(([pid]) => pid);
  }
}
