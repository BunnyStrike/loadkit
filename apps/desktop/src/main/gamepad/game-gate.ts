// When the controller belongs to a game rather than to Loadkit. Both of Loadkit's pad readers keep hearing
// presses after a game takes the screen: the evdev reader (index.ts) reads every pad node itself, and
// Chromium's Gamepad API kept reporting the pad to Loadkit's visible, unfocused page (useInput.ts).
// Measured on the Steam Machine (2026-10-27): with They Hunger in front, the d-pad moved Loadkit's hidden
// selection and every A pressed it: one website opened and 14 launches of Half-Life that Steam refused
// (AppError_16, already running). Kept free of Electron and child_process so it is unit-testable.

/** Steam's own UI, as gamescope's focused app. */
const STEAM_UI_APP = 769;

export interface GamescopeFront {
  pid: number | null;
  /** The focused app, when gamescope says. It can differ from the window's: with Steam's menu open it is
   *  Steam's UI, while the window and pid stay the owner's (measured on the Steam Machine, 2026-10-30). */
  app?: number;
}

/** Who owns the window in front, from a gamescope root's `xprop -root GAMESCOPE_FOCUSED_WINDOW
 *  GAMESCOPE_FOCUSED_APP GAMESCOPE_FOCUSABLE_WINDOWS` (a flat list of window, app id, pid triples): its pid,
 *  or `pid: null` for a window gamescope does not list (a game still opening). Null when this cannot say:
 *  not gamescope's root, no window focused, or no list to look it up in. By pid, not app id, so a game
 *  Loadkit started under its own Steam shortcut is told apart from Loadkit. */
export function gamescopeFront(xprop: string): GamescopeFront | null {
  const focused = /^GAMESCOPE_FOCUSED_WINDOW\(CARDINAL\) = (\d+)$/m.exec(xprop)?.[1];
  const list = /^GAMESCOPE_FOCUSABLE_WINDOWS\(CARDINAL\) = ([\d, ]+)$/m.exec(xprop)?.[1].split(',').map((n) => n.trim());
  if (focused === undefined || focused === '0' || !list || list.length < 3) return null;
  const app = /^GAMESCOPE_FOCUSED_APP\(CARDINAL\) = (\d+)$/m.exec(xprop)?.[1];
  const withApp = app === undefined ? {} : { app: Number(app) };
  for (let i = 0; i + 2 < list.length; i += 3) {
    if (list[i] === focused) return { pid: Number(list[i + 2]), ...withApp };
  }
  return { pid: null, ...withApp };
}

/** Reads gamescope's front window from the first of `displays` whose root carries it, and keeps asking that
 *  one. Gamescope publishes it on its first Xwayland (:0) while Loadkit itself may draw on another (:1,
 *  measured). */
export function readGamescopeFront(d: { displays: readonly string[]; xprop: (display: string) => Promise<string> }) {
  let known: string | undefined;
  return async (): Promise<GamescopeFront | null> => {
    for (const display of known ? [known] : d.displays) {
      const seen = gamescopeFront(await d.xprop(display).catch(() => ''));
      if (seen) {
        known = display;
        return seen;
      }
    }
    known = undefined;
    return null;
  };
}

/** True when `pid` descends from `ancestor`: what Loadkit itself started (a manual game, Prism, the web-app
 *  kiosk, a managed game). `parentOf` reads /proc/<pid>/stat; a broken chain (an exited parent, so the game
 *  was reparented to Steam's reaper) reads as not Loadkit's. */
export async function descendsFrom(pid: number, ancestor: number, parentOf: (pid: number) => Promise<number | null>): Promise<boolean> {
  for (let at: number | null = pid, hops = 0; at !== null && at > 1 && hops < 32; hops++) {
    at = await parentOf(at);
    if (at === ancestor) return true;
  }
  return false;
}

/** The parent pid from a /proc/<pid>/stat line; the command name may itself contain spaces or brackets. */
export function parentFromStat(stat: string): number | null {
  const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  return Number.isSafeInteger(ppid) ? ppid : null;
}

export interface GameGateDeps {
  /** Loadkit's main process: the owner of its windows. */
  pid: number;
  /** A Steam game, or one Loadkit's runner started, is running. */
  gameRunning(): Promise<boolean>;
  /** Who owns the window in front, by gamescope (gamescopeFront); null when it cannot say. */
  front(): Promise<GamescopeFront | null>;
  startedByLoadkit(pid: number): Promise<boolean>;
  /** Electron's own focus, for when gamescope cannot say (a desktop session). */
  windowFocused(): boolean;
  now?: () => number;
  /** Each change of mind, with how it was decided and why: so a pad that stopped working, or came back late, can be
   *  explained from the log alone. */
  log?: (suspended: boolean, via: 'gamescope' | 'focus' | 'failed', why: GateReason) => void;
}

/** Why the gate decided as it did. `steamUi`: Steam's UI has the focus. `loadkit`: Loadkit's own window is in front.
 *  `gameRunning`: a game runs and something other than Loadkit is in front. `loadkitChild`: Loadkit started what is in
 *  front. `other`: none of those. `focus`: gamescope could not say, so Electron's focus decided. `failed`: the check
 *  failed or timed out. */
export type GateReason = 'steamUi' | 'loadkit' | 'gameRunning' | 'loadkitChild' | 'other' | 'focus' | 'failed';

/**
 * Decides, per press, whether it belongs to a game in front of Loadkit, or to Steam's UI. Asks gamescope
 * first, so a press while Loadkit is in front costs one xprop and nothing else. Steam's UI as the focused app
 * always holds the press: its menu can be open over Loadkit or a game with their window still in front, and
 * Loadkit must not act behind it. Something else in front holds the press when
 * a game is running (the Steam reaper scan, the runner) or that window is Loadkit's own child; anything
 * else in front leaves things as they were. With the game in the
 * background and Loadkit back in front, the pad is Loadkit's again. Without gamescope, Electron's focus
 * stands in for "in front". A check that fails or outlasts `timeoutMs` lets the press through: a pad that
 * wrongly stops working in Loadkit is worse than the old leak. A result that lets presses through is reused for
 * `freshMs`, so a held direction's repeats do not each pay for a check. A result that holds them is reused only for
 * `heldFreshMs`: while a game has the pad nobody waits on the check, but a stale hold is what keeps the pad from
 * Loadkit after the game quits (LOAD-159: Half-Life's handback took 550-650 ms against a 500 ms limit). `invalidate()`
 * drops the reused result at once, for a caller that hears gamescope's focus change. While that caller says it hears
 * every change (`following`), "Loadkit is in front" is reused until the next one, so presses in Loadkit pay for no check
 * at all (LOAD-158: each xprop showed up in the press-to-screen time).
 */
export function createGameGate(deps: GameGateDeps, freshMs = 250, timeoutMs = 2000, heldFreshMs = 150) {
  const now = deps.now ?? Date.now;
  let last: { at: number; suspended: boolean; why: GateReason } | null = null;
  let following = false;
  let pending: Promise<boolean> | null = null;
  // Bumped by invalidate(): a check that started before the focus changed answers its own presses but is not reused.
  let generation = 0;
  async function decide(): Promise<[boolean, 'gamescope' | 'focus', GateReason]> {
    const front = await deps.front().catch(() => null);
    if (!front) return [!deps.windowFocused() && (await deps.gameRunning()), 'focus', 'focus'];
    if (front.app === STEAM_UI_APP) return [true, 'gamescope', 'steamUi'];
    if (front.pid === deps.pid) return [false, 'gamescope', 'loadkit'];
    if (await deps.gameRunning()) return [true, 'gamescope', 'gameRunning'];
    const child = front.pid !== null && (await deps.startedByLoadkit(front.pid));
    return [child, 'gamescope', child ? 'loadkitChild' : 'other'];
  }
  async function check(): Promise<boolean> {
    const startedIn = generation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), timeoutMs); });
    const [suspended, via, why] = await Promise.race([decide(), late])
      .catch((): [boolean, 'failed', GateReason] => [false, 'failed', 'failed'])
      .finally(() => clearTimeout(timer));
    if (startedIn !== generation) return suspended; // The focus has moved on. Only the press that asked gets this.
    if (suspended !== (last?.suspended ?? false)) deps.log?.(suspended, via, why);
    // "Nothing of ours" can be a window gamescope has only just put in front and not listed yet, so it is never reused.
    last = { at: why === 'other' ? Number.NEGATIVE_INFINITY : now(), suspended, why };
    return suspended;
  }
  return {
    suspended(): Promise<boolean> {
      if (last && following && last.why === 'loadkit' && last.at !== Number.NEGATIVE_INFINITY) return Promise.resolve(false);
      if (last && now() - last.at < (last.suspended ? heldFreshMs : freshMs)) return Promise.resolve(last.suspended);
      if (pending) return pending;
      const mine: Promise<boolean> = check().finally(() => { if (pending === mine) pending = null; });
      return (pending = mine);
    },
    /** Forget the reused result, so the next press checks again: gamescope's focused app just changed. The next
     *  change of mind is still logged against the last answer. */
    invalidate(): void {
      generation++;
      pending = null; // a check under way may have looked before the change
      if (last) last = { ...last, at: Number.NEGATIVE_INFINITY };
    },
    /** Whether invalidate() is called for every focus change from now on. */
    following(on: boolean): void {
      following = on;
    },
  };
}

export { holdForGames } from '../../shared/hold-for-games';
