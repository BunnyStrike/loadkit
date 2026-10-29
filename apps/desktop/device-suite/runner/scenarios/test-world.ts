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

export type WorldOpts = {
  /** Games in Loadkit's library (default: all five). */
  library?: GameId[];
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
  /** Loadkit ignores presses this long after it takes focus. */
  loadkitDelayMs?: number;
  steamModel?: string | null;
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
const STEAM_PID = 900;
const TABS = ['library', 'games', 'apps', 'guides'];
const TAB_OF: Record<string, string> = { 'game-details': 'games', detail: 'apps', settings: 'settings' };
const INTENT: Record<string, string> = { a: 'confirm', b: 'back', rb: 'tabNext', lb: 'tabPrev', start: 'menu' };
const PAD_NODE = '/dev/input/event99';
export const REAL_PAD_NODE = '/dev/input/event12';
const BUTTON_LABELS: Record<string, string> = { 'game-details::play': 'Play', 'detail::launch': 'Launch', 'settings-nav-quit': 'Quit Loadkit' };

export class World {
  now = 1_000_000;
  front: Front = { kind: 'steam' };
  focusSince = 1_000_000;
  channel: TestChannelEvent[] = [];
  probeLog: ProbeLogLine[] = [];
  steamLines: string[] = [];
  procs = new Map<number, Proc>();
  presses: { button: string; at: number }[] = [];
  steamPresses: number[] = [];
  plugged = false;
  shots: string[] = [];
  private prev: Front = { kind: 'steam' };
  private route = 'library';
  private pos: [number, number] = [0, 0];
  private detailGame: GameId | null = null;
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
      case 'games': return { rows: [bar, tiles(['halflife', 'theyhunger', 'alanwake', 'probe'])], at: [1, 0] };
      case 'apps': return { rows: [bar, tiles(['kiosk'])], at: [1, 0] };
      case 'game-details': return { rows: [['game-details::back'], ['game-details::play']], at: [0, 0] };
      case 'detail': return { rows: [['detail::launch']], at: [0, 0] };
      case 'settings': return { rows: [['settings-nav-display'], ['settings-nav-quit']], at: [0, 0] };
      default: return { rows: [bar, ['shelf-recent::tile']], at: [1, 0] };
    }
  }
  private focusKey = () => this.screen().rows[this.pos[0]]?.[this.pos[1]] ?? null;
  private emit(e: TestChannelEvent) {
    this.channel.push(e);
  }
  private nav(at: number) {
    const key = this.focusKey();
    const label = key === null ? undefined : BUTTON_LABELS[key] ?? (Object.values(GAME_INFO).find((g) => g.key === key)?.label);
    this.emit({ t: 'nav', at, route: this.route, focus: key, ring: true, ...(label ? { label } : {}) });
  }
  private goto(route: string, at: number) {
    this.route = route;
    this.pos = [...this.screen().at];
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
  }
  /** Focus moves after `focusSince`: before it, the previous owner still has it. */
  private effective(at = this.now): Front {
    return at >= this.focusSince ? this.front : this.prev;
  }
  private info(f: Front = this.effective()) {
    if (f.kind === 'loadkit') return { window: '0x10', app: '3219050300', pid: this.lkPid };
    if (f.kind === 'game') return { window: '0x20', app: String(GAME_INFO[f.id].app), pid: GAME_INFO[f.id].pid };
    return { window: '0x30', app: '769', pid: STEAM_PID };
  }
  private launchGame(id: GameId, at: number) {
    this.spawn(GAME_INFO[id].cmd, id, GAME_INFO[id].pid);
    this.steamLines.push(`${at} ExecuteSteamURL steam://rungameid/${GAME_INFO[id].app}`);
    this.setFront({ kind: 'game', id }, at + 600);
  }
  private quit(pid: number, at: number) {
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
      this.setFront({ kind: 'steam' }, at + 150);
    }
  }

  // ---- the pad
  press(button: string, requested?: number): number {
    const at = Math.max(this.now, requested ?? this.now);
    this.now = at;
    this.presses.push({ button, at });
    const f = this.effective(at);
    if (this.opts.realPadNoise) this.emit({ t: 'press', at: at + 1, path: 'evdev', intent: 'down', fate: 'acted', node: REAL_PAD_NODE });
    if (button === 'guide' && (f.kind === 'loadkit' || f.kind === 'game')) {
      this.setFront({ kind: 'menu', under: f.kind === 'loadkit' ? 'loadkit' : f.id }, at + 80);
    } else if (f.kind === 'menu') {
      if (this.opts.menuLeaksToOwner) {
        if (f.under === 'loadkit') this.loadkitPress(button, at);
        else if (f.under === 'probe') this.probeLog.push({ at: at + 4, button: `dpad_${button}`, instance: 1 });
      }
      if (button === 'b') this.setFront(f.under === 'loadkit' ? { kind: 'loadkit' } : { kind: 'game', id: f.under }, at + 120);
      if (button === 'a' && !this.opts.switchFails) this.setFront(f.under === 'loadkit' ? { kind: 'game', id: this.runningGame()! } : { kind: 'loadkit' }, at + 150);
    } else if (f.kind === 'steam') {
      this.steamPresses.push(at);
    } else if (f.kind === 'loadkit') {
      if (this.procs.get(this.lkPid)?.alive && at >= this.focusSince + (this.opts.loadkitDelayMs ?? 40)) this.loadkitPress(button, at);
    } else if (this.procs.get(GAME_INFO[f.id].pid)?.alive) {
      this.gamePress(f.id, button, at);
    }
    this.now = at + (requested === undefined ? 120 : 10); // the scenario's pause between presses; a probe press is followed soon by the next
    return at;
  }
  private gamePress(id: GameId, button: string, at: number) {
    if (this.opts.stealFocusFrom?.includes(id)) this.setFront({ kind: 'steam' }, at + 20);
    if (id === 'probe') this.probeLog.push({ at: at + 4, button: `dpad_${button}`, instance: 1 });
    if (this.opts.urlLeakFor?.includes(id) && !this.steamLines.some((l) => l.includes('rungameid/999'))) this.steamLines.push(`${at} ExecuteSteamURL steam://rungameid/999`);
    if (this.opts.navOnlyLeakFor?.includes(id)) {
      const rows = this.screen().rows;
      this.pos = [0, 0];
      this.emit({ t: 'nav', at: at + 3, route: this.route, focus: rows[0]?.[0] ?? null, ring: true });
    }
    if (this.opts.leakActedFor?.includes(id)) this.loadkitPress(button, at);
    else if (!this.opts.silentGate) for (const path of ['chromium', 'evdev'] as const) this.emit({ t: 'press', at: at + 2, path, intent: button as never, fate: 'held', node: PAD_NODE });
  }
  private runningGame = () => [...this.procs.values()].find((p) => p.alive && p.game)?.game;

  private loadkitPress(button: string, at: number) {
    this.emit({ t: 'press', at: at + 3, path: 'evdev', intent: (INTENT[button] ?? button) as never, fate: 'acted', node: PAD_NODE });
    const rows = this.screen().rows;
    const [r, c] = this.pos;
    const at4 = at + 4;
    const move = (nr: number, nc: number) => {
      if (rows[nr]) this.pos = [nr, Math.min(nc, rows[nr]!.length - 1)];
      this.nav(at4);
    };
    if (button === 'up') move(r - 1, c);
    else if (button === 'down') move(r + 1, c);
    else if (button === 'left') move(r, Math.max(0, c - 1));
    else if (button === 'right') move(r, Math.min(c + 1, rows[r]!.length - 1));
    else if (button === 'rb' || button === 'lb') {
      const tab = TAB_OF[this.route] ?? this.route;
      const i = TABS.indexOf(tab);
      this.goto(TABS[((i === -1 ? 0 : i) + (button === 'rb' ? 1 : -1) + TABS.length) % TABS.length]!, at4);
    } else if (button === 'start') this.goto(this.route === 'settings' ? 'library' : 'settings', at4);
    else if (button === 'a') this.confirm(at4);
    else this.nav(at4);
  }
  private confirm(at: number) {
    const key = this.focusKey();
    const game = (Object.keys(GAME_INFO) as GameId[]).find((g) => GAME_INFO[g].key === key);
    if (game && this.route === 'apps') return this.goto('detail', at);
    if (game) {
      this.detailGame = game;
      return this.goto('game-details', at);
    }
    if (key === 'game-details::play' && this.detailGame) return this.launchGame(this.detailGame, at);
    if (key === 'detail::launch') return this.launchGame('kiosk', at);
    if (key === 'settings-nav-quit') {
      const release = `${at} ExecuteSteamURL steam://forceinputappid/0`;
      const close = `${at + 90} Game process removed AppID 3219050300`;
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
      'pad.plug': () => ((this.plugged = true), { tag: 'suite', rawNode: PAD_NODE, steamNode: null }),
      'pad.unplug': () => void (this.plugged = false),
      'pad.press': (a) => ({ at: this.press(String(a.button), a.at as number | undefined) }),
      'focus.read': () => ((this.now += 20), this.info()), // each look is a poll, 20 ms apart
      'focus.wait': (a) => {
        const i = this.info(this.front);
        const ok = (a.pid !== undefined && a.pid === i.pid) || (a.app !== undefined && String(a.app) === i.app);
        if (!ok) throw new Error(`focus.wait timed out (focus is pid ${i.pid})`);
        this.now = Math.max(this.now, this.focusSince);
        return { ...i, at: this.focusSince };
      },
      'proc.find': (a) => {
        const re = new RegExp(String(a.pattern));
        return { pids: [...this.procs].filter(([, p]) => p.alive && re.test(p.cmd)).map(([pid]) => pid) };
      },
      'proc.kill': (a) => void this.quit(Number(a.pid), this.now),
      'proc.exited': (a) => ({ at: this.procs.get(Number(a.pid))?.exitAt ?? this.now }),
      'steam.url': (a) => {
        if ([...this.procs.values()].some((p) => p.alive && /Loadkit-/.test(p.cmd))) throw new Error('Loadkit is already running');
        this.steamLines.push(`${this.now} ExecuteSteamURL ${a.url}`);
        this.lkPid = this.spawn('/home/deck/Applications/Loadkit-0.1.0-suite-abc.AppImage --user-data-dir=/home/deck/.config/@novalite/loadkit-desktop', undefined, 500 + this.launches++);
        this.procs.set(this.lkPid + 1000, { cmd: 'reaper SteamLaunch AppId=3219050300 -- /home/deck/Loadkit-0.1.0.AppImage', alive: true });
        this.now += 1500;
        this.setFront({ kind: 'loadkit' }, this.now);
        this.route = 'library';
        this.pos = [...this.screen().at];
        return {};
      },
      'channel.connect': () => {
        if (this.opts.noChannel) throw new Error('test channel not reachable');
        const hello = { t: 'hello' as const, at: this.now, pid: this.lkPid, version: '0.1.0' };
        this.channel.push(hello);
        return { hello };
      },
      'steamlog.mark': () => ({ mark: this.steamLines.length }),
      'steamlog.since': (a) => {
        const lines = this.steamLines.slice(Number(a.mark));
        return { lines, urls: lines.filter((l) => l.includes('ExecuteSteamURL')).map((l) => l.split('ExecuteSteamURL ')[1]!), appErrors: [] };
      },
      'probe.log': () => ({ lines: [...this.probeLog] }),
      'capture.start': () => ({}),
      'capture.stop': () => ({}),
      'capture.firstChange': (a) => {
        const press = this.steamPresses.find((at) => at + 30 >= Number(a.afterAt));
        return press === undefined ? { at: null } : { at: press + 30 };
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
      h: this.helper(), ssh: this.ssh(), tag: 'suite', steamModel: this.opts.steamModel === undefined ? 'xbox360' : this.opts.steamModel,
      knownFailures: [], previousFlaky: [], artifactsDir: mkdtempSync(join(tmpdir(), 'device-suite-world-')),
      realPads: this.opts.realPadNoise ? [{ node: REAL_PAD_NODE, name: 'DualSense', uniq: 'aa:bb' }] : [],
    };
  }
  alive(): number[] {
    return [...this.procs].filter(([, p]) => p.alive).map(([pid]) => pid);
  }
}
