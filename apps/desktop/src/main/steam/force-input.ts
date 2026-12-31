import { execFile, spawnSync } from 'node:child_process';
import { closeSync, constants as fsConstants, fstatSync, openSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Steam's own release value: appId 0 = "give input control back to whatever Steam would
 *  otherwise assign" (its own UI/menu), fired on quit so Steam Input doesn't stay pinned to an
 *  app that no longer exists. Documented via observed behaviour, not a Valve doc page — see the
 *  ticket's on-hardware measurement in the commit message for `steam://forceinputappid/<AppID>`
 *  itself. */
export const STEAM_FORCE_INPUT_RELEASE_URL = 'steam://forceinputappid/0';

/** Closes Steam's keyboard. Loadkit going away with it open leaves gamescope with no focused window and a frozen screen
 *  until Guide is pressed; this URL brings Steam back without one (Steam Machine, 2026-11-06). Nothing else closes it:
 *  sending `steam://open/keyboard` again doesn't. */
export const STEAM_KEYBOARD_CLOSE_URL = 'steam://close/keyboard';

/** Steam's own UI, as gamescope's focused app and as a pin target. */
export const STEAM_UI_APP_ID = '769';

const DIGITS_ONLY_RE = /^\d+$/;

export interface SteamForceInputPlan {
  appId: string;
  url: string;
}

/**
 * Pure decision: is there a Steam Input "force our own layout" call worth making, and what URL
 * would make it. This is the universal fix for the SteamOS Game Mode controller bug (see
 * `NoControllerHint`'s `desktopLayout` case for the failure this repairs): Steam applies the
 * DESKTOP layout to Loadkit because "Use Desktop Configuration in Launcher" waits for an overlay
 * handshake Electron never gives. Firing `steam://forceinputappid/<AppID>` (Valve-documented,
 * confirmed live on a real Steam Machine 2026-09-04 — a community report that it "does nothing on
 * Linux" is FALSE on current SteamOS) makes Steam apply the user's real gamepad layout instead.
 *
 * Requires BOTH:
 *  - `platform === 'linux'` — this is a SteamOS/Steam Input mechanism; nothing to do on the
 *    macOS/Windows dev boxes this code also runs on.
 *  - a non-empty, all-digits `env.SteamAppId` — only present when STEAM ITSELF launched us
 *    (`reaper SteamLaunch AppId=<n>` sets it; measured on-device). A manually-run dev build, or
 *    Loadkit launched some other way, has no Steam app-id context to force, and firing a bogus/
 *    stale id would be actively wrong rather than merely a no-op.
 *
 * The app id in the returned URL always comes from `env` — never hardcode Loadkit's own numeric
 * Steam app id here (it drifts; tests use a fixture value, this function must not).
 */
export function steamForceInputPlan(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): SteamForceInputPlan | null {
  if (platform !== 'linux') return null;
  const appId = env['SteamAppId'];
  if (!appId || !DIGITS_ONLY_RE.test(appId)) return null;
  return { appId, url: `steam://forceinputappid/${appId}` };
}

export type ForceSteamInputVia = 'steam-pipe' | 'steam-cli' | 'open-external' | 'none';

export interface ForceSteamInputResult {
  ok: boolean;
  via: ForceSteamInputVia;
  error?: string;
}

export interface ForceSteamInputDeps {
  /** Hands the URL straight to the running Steam (see writeSteamPipe). Throws when it can't, and the
   *  `steam` command takes over. Left out, only the command is used. */
  writePipe?: (url: string) => void;
  /** Runs `steam -ifrunning <url>`. Defaults to `child_process.execFile('steam', args)` wrapped
   *  in a promise that rejects on a nonzero exit / spawn failure (e.g. ENOENT when `steam` isn't
   *  on PATH — a Flatpak Steam install commonly has no CLI wrapper exposed this way). Injectable
   *  so tests never spawn a real process, matching the existing pattern in
   *  ../launch/game-launch.ts and ../steam/launch.ts. */
  exec?: (file: string, args: string[]) => Promise<void>;
  /** Electron's `shell.openExternal`, used ONLY when `exec` above rejects. Injectable for the
   *  same reason 'electron' can't be imported into a plain vitest process — see
   *  ../launch/game-launch.ts's identical comment on `openExternal`. */
  openExternal?: (url: string) => Promise<void>;
}

function defaultExec(file: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(file, args, (err) => {
      if (err) rejectPromise(err);
      else resolvePromise();
    });
  });
}

export interface SteamPipeFs {
  open(path: string): number;
  isFifo(fd: number): boolean;
  write(fd: number, line: string): void;
  close(fd: number): void;
}

const REAL_PIPE_FS: SteamPipeFs = {
  // Never blocks: with no Steam reading the pipe, the open fails with ENXIO.
  open: (path) => openSync(path, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK),
  isFifo: (fd) => fstatSync(fd).isFIFO(),
  write: (fd, line) => void writeSync(fd, line),
  close: (fd) => closeSync(fd),
};

export function steamPipePath(home: string): string {
  return join(home, '.steam', 'steam.pipe');
}

/** The line Steam reads from its pipe to act on a URL: what `steam -ifrunning <url>` itself writes there. */
export function steamPipeLine(url: string, home: string): string {
  return `'${join(home, '.steam', 'root', 'ubuntu12_32', 'steam')}' '-ifrunning' '${url}'`;
}

/**
 * Hands a steam:// URL to the running Steam through its command pipe, `~/.steam/steam.pipe`, which is
 * where `steam -ifrunning` ends up. Throws if the pipe is missing, nothing reads it, or the URL or home
 * can't be quoted. The pipe is Steam's own and undocumented, so the caller keeps the command as a fallback.
 *
 * WHY. Steam's menu has to get the pad as soon as it opens. Measured on the Steam Machine (2026-11-06),
 * from the moment Steam's menu took focus over a game:
 * - `steam -ifrunning` from Loadkit took about 190 ms to get through Steam's wrapper scripts, and a press
 *   still reached the game about 200 ms after focus (none at about 400 ms).
 * - Writing to the pipe took under 1 ms, and a press reached the game at 25 ms but not at 50 ms. With no
 *   pin at all, Steam itself gives the same result.
 *
 * Synchronous on purpose: the open can't block, and it stays off the libuv threadpool.
 */
export function writeSteamPipe(url: string, home: string = homedir(), fs: SteamPipeFs = REAL_PIPE_FS): void {
  if (!/^steam:\/\/[\w/]+$/.test(url)) throw new Error(`refusing to quote ${url}`);
  if (home.includes("'") || /[\r\n]/.test(home)) throw new Error('refusing to quote the home directory');
  const fd = fs.open(steamPipePath(home));
  try {
    if (!fs.isFifo(fd)) throw new Error('steam.pipe is not a pipe');
    fs.write(fd, `${steamPipeLine(url, home)}\n`);
  } finally {
    fs.close(fd);
  }
}

/**
 * Fires a Steam Input force-apply target (either `steamForceInputPlan`'s own url, or the release
 * url) at Steam. Never throws — this is called fire-and-forget from a startup timer, a window
 * `focus` handler, and the quit fallback in main/index.ts, none of which may be blocked or crashed by a failed
 * OS call.
 *
 * Tries the pipe first when `writePipe` is given. Then `steam -ifrunning <url>` (the mechanism the ticket measured working); on failure,
 * falls back to `shell.openExternal(url)` so the OS's own registered `steam://` handler gets a
 * shot at it (covers a `steam` binary missing from PATH). Reports `{ ok:false, via:'none' }` only
 * when both paths fail, and never when only `openExternal` was never provided at all — a caller
 * that omits it (there is no Electron `shell` to call from a plain script/test) still gets an
 * honest steam-cli-only result rather than a crash.
 */
export async function forceSteamInput(
  target: { url: string },
  deps: ForceSteamInputDeps = {},
): Promise<ForceSteamInputResult> {
  if (deps.writePipe) {
    try {
      deps.writePipe(target.url);
      return { ok: true, via: 'steam-pipe' };
    } catch {
      // Steam moved or dropped the pipe, or isn't running: the command below still decides.
    }
  }
  const exec = deps.exec ?? defaultExec;
  try {
    await exec('steam', ['-ifrunning', target.url]);
    return { ok: true, via: 'steam-cli' };
  } catch (execErr) {
    if (!deps.openExternal) return { ok: false, via: 'none', error: String(execErr) };
    try {
      await deps.openExternal(target.url);
      return { ok: true, via: 'open-external' };
    } catch (openErr) {
      return { ok: false, via: 'none', error: String(openErr) };
    }
  }
}

/** How long a quit may wait for `steam -ifrunning` to hand Steam the release. Measured on the Steam
 *  Machine 2026-10-22: the release fired from before-quit reached Steam 1-2 s after the quit. At the
 *  cap the `steam` process is killed, so a release still on its way is lost; the external release
 *  watcher (input-release-watcher.ts) still sends one once we are gone. */
export const STEAM_INPUT_EXIT_RELEASE_TIMEOUT_MS = 4000;

export interface ReleaseBeforeExitDeps {
  spawnSync?: (
    file: string,
    args: string[],
    opts: { timeout: number; killSignal: 'SIGKILL'; stdio: 'ignore' },
  ) => { status: number | null; signal?: NodeJS.Signals | null; error?: Error };
  now?: () => number;
}

/**
 * Releases the pin for the quit path, and blocks until `steam -ifrunning` has handed the release to
 * the running Steam client. Synchronous on purpose.
 *
 * WHY. Steam picks a controller config when the focused window changes, and while the pin is set
 * that choice is the pinned app. Loadkit's window going away on quit is such a change. Measured on
 * the Steam Machine (console_log, controller_ui and controller logs, 2026-10-22 to 2026-10-27):
 * whenever the release reached Steam AFTER the window went away, controller_ui logged
 *
 *     OnFocusWindowChanged URL Forcing to window type: k_EWindowTypeGame, 3219050300
 *
 * at the exit, controller.txt queued activation for Loadkit's dead shortcut id, and Steam's UI got
 * no controller config at all until the user pressed Guide (6 s, 43 s, ~2 min). The release that
 * arrived a moment later changed nothing, because Steam only re-chooses on the next focus change.
 * When the release reached Steam while Loadkit's window was still up (2026-10-25 21:47:40), the
 * exit went straight to Steam's UI (`ClientUI, AppID 769`), as every other non-Steam shortcut's
 * exit does. The old fire-and-forget release lost that race on every Settings → Quit.
 *
 * So the quit blocks here until `steam -ifrunning` has handed the release over, capped so a stuck
 * steam cannot hold the quit. Its exit means the client has the URL, not that it has acted on it, so
 * this narrows the race rather than proving it closed; the device logs are the check. Never throws.
 */
export function releaseSteamInputBeforeExit(deps: ReleaseBeforeExitDeps = {}): { ok: boolean; ms: number; error?: string } {
  const run = deps.spawnSync ?? ((file, args, opts) => spawnSync(file, args, opts));
  const now = deps.now ?? Date.now;
  const started = now();
  try {
    const r = run('steam', ['-ifrunning', STEAM_FORCE_INPUT_RELEASE_URL], {
      timeout: STEAM_INPUT_EXIT_RELEASE_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      stdio: 'ignore',
    });
    const ms = now() - started;
    if (r.error) return { ok: false, ms, error: String(r.error) };
    if (r.status !== 0) return { ok: false, ms, error: r.status === null ? `steam killed by ${String(r.signal)}` : `steam exited ${r.status}` };
    return { ok: true, ms };
  } catch (err) {
    return { ok: false, ms: now() - started, error: String(err) };
  }
}

/**
 * Throttle for the window `focus`-triggered re-fire (wired in main/index.ts): Steam re-evaluates
 * controller layouts on focus changes (e.g. returning from the Steam overlay/menu), so refiring on
 * focus is the correct behaviour — but a burst of focus events (alt-tabbing, the overlay
 * opening/closing rapidly) must not spam `steam -ifrunning` in a loop. Kept as its own tiny
 * stateful factory (not inlined in main/index.ts) so it is unit-testable with vitest fake timers
 * without any Electron import, matching how every other piece of this feature is factored for
 * testability.
 */
export function createFocusRefireThrottle(nowFn: () => number = Date.now, throttleMs = 5000) {
  // -Infinity, not 0: `now - lastFireAt < throttleMs` must be false on the very first call even
  // when the injected clock itself starts at 0 (as several tests do), or the first-ever focus
  // event would be silently swallowed by the throttle meant only for the SECOND one onward.
  let lastFireAt = -Infinity;
  return {
    /** True (and records the firing) if the throttle window has elapsed since the last allowed
     *  fire; false (no side effect — caller must not fire) if still within it. */
    tryFire(): boolean {
      const now = nowFn();
      if (now - lastFireAt < throttleMs) return false;
      lastFireAt = now;
      return true;
    },
  };
}

/** True when Steam is running a game other than `ownAppId` (Steam wraps every game it launches in
 *  `reaper SteamLaunch AppId=<n>`). While it runs, Steam Input belongs to that game: pinning it to
 *  Loadkit leaves the game with no controller (measured on the Steam Machine 2026-10-23: They
 *  Hunger had no pad when launched from Loadkit, and a working one when launched from Steam). */
export function otherSteamGameRunning(ownAppId: string, commands: readonly string[][]): boolean {
  return commands.some((argv) => {
    const at = argv.findIndex((arg) => /(^|\/)reaper$/.test(arg));
    if (at < 0 || argv[at + 1] !== 'SteamLaunch') return false;
    const id = argv.slice(at + 2).find((arg) => arg.startsWith('AppId='))?.slice('AppId='.length);
    return !!id && /^\d+$/.test(id) && id !== ownAppId;
  });
}

export async function scanOtherSteamGame(ownAppId: string, proc = '/proc'): Promise<boolean> {
  const { readdir, readFile } = await import('node:fs/promises');
  const commands: string[][] = [];
  for (const pid of await readdir(proc).catch(() => [] as string[])) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      commands.push((await readFile(`${proc}/${pid}/cmdline`, 'utf8')).split('\0').filter(Boolean));
    } catch {
      // Exited or not ours.
    }
  }
  return otherSteamGameRunning(ownAppId, commands);
}

export interface SteamInputArbiterDeps {
  /** Pins Steam Input to Loadkit. */
  force(): void;
  /** Pins Steam Input to another app. Returns once Steam has been handed the URL. */
  pinTo?(appId: string): void | Promise<void>;
  release(): void;
  /** Loadkit's own Steam app id, which is what gamescope reports for it and for its child games. */
  ownApp?(): string | null;
  otherGameRunning(): Promise<boolean>;
  now?: () => number;
  /** Re-checks a focus that found another game running, so Loadkit takes the pad back once it ends. */
  later?: (fn: () => void, ms: number) => void;
}

/**
 * Decides when Loadkit holds Steam Input. Loadkit pins the controller to itself so its own UI gets
 * the gamepad layout (see steamForceInputPlan), but a pin held while a Steam game runs leaves that
 * game with no controller. So: release right before Loadkit starts a Steam game, and never grab
 * while another Steam game runs, even if Loadkit's window gets focus meanwhile (it does, e.g. around
 * the Steam menu). Loadkit's own child games (managed GOG/Epic) keep the pin, as before. A focus
 * while already holding re-fires at most every `refreshMs`, the old focus refresh.
 *
 * While held, the pin follows gamescope's focused app (`focusedApp`). Measured on the Steam Machine
 * (2026-11-05) with Half-Life in front and Loadkit closed, so only the pin differed:
 * - With no pin, Guide logs `OnFocusWindowChanged to window type: ...ClientUI, AppID 769` and the pad moves
 *   Steam's menu. With a pin, it logs `URL Forcing to window type: k_EWindowTypeGame, <pinned>`, the pad
 *   keeps the pinned app's controls, and the menu cannot be moved.
 * - A release while the menu is open changes nothing: Steam only chooses again on the next focus change.
 *   A pin takes effect at once, and a pin to 769 makes the menu move.
 * - A release after that leaves a game on the UI's controls until the next focus change, so an app that is
 *   not Loadkit is pinned first and then released, which leaves its own menu handling as if no pin was ever held.
 */
export function createSteamInputArbiter(deps: SteamInputArbiterDeps, refreshMs = 5000, recheckMs = 2000, launchGraceMs = 30_000) {
  const later = deps.later ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms).unref?.());
  const now = deps.now ?? Date.now;
  const refresh = createFocusRefireThrottle(now, refreshMs);
  let held = false;
  let generation = 0;
  let exiting = false;
  // Steam takes a few seconds to start a game; a focus in that gap must not re-pin before it shows up.
  let launchedAt = -Infinity;
  // Steam's UI is the focused app: its menu is open, or Steam's home is in front.
  let steamUiUp = false;
  const pin = () => {
    if (steamUiUp && deps.pinTo) void deps.pinTo(STEAM_UI_APP_ID);
    else deps.force();
  };
  const release = () => {
    generation++;
    if (!held) return;
    held = false;
    deps.release();
  };
  async function settle(mine: number): Promise<void> {
    const busy = await deps.otherGameRunning().catch(() => false);
    if (mine !== generation || exiting) return; // a newer focus, a launch or the quit superseded this one
    if (busy) launchedAt = -Infinity; // the game appeared; from now on its exit decides
    if (busy || now() - launchedAt < launchGraceMs) {
      if (held) {
        held = false;
        deps.release();
      }
      later(() => void settle(mine), recheckMs);
      return;
    }
    if (held && !refresh.tryFire()) return;
    if (!held) refresh.tryFire();
    held = true;
    pin();
  }
  return {
    focused: () => settle(++generation),
    /** Gamescope's focused app changed. */
    async focusedApp(appId: string): Promise<void> {
      const wasUiUp = steamUiUp;
      steamUiUp = appId === STEAM_UI_APP_ID;
      if (!held || exiting) return;
      if (steamUiUp) {
        await deps.pinTo?.(STEAM_UI_APP_ID);
      } else if (appId === deps.ownApp?.()) {
        if (wasUiUp) deps.force();
      } else {
        // Dropped first, so nothing in flight can re-pin between the two calls.
        generation++;
        held = false;
        await deps.pinTo?.(appId);
        deps.release();
      }
    },
    gameLaunching() {
      launchedAt = now();
      release();
    },
    /** The launch never went out: take the pad back for Loadkit now. */
    launchFailed() {
      launchedAt = -Infinity;
      return settle(++generation);
    },
    /** Loadkit is quitting: never pin again, and drop any focus check still in flight, so no pin can
     *  reach Steam after the quit's release (see releaseSteamInputBeforeExit). The caller releases. */
    exiting() {
      exiting = true;
      generation++;
      held = false;
    },
    /** Take over from another holder of the pin, which is set (`isHeld`) or not. `launched` is when Loadkit last
     *  started a Steam game, which may not have shown up yet. Drops any check in flight. */
    adopt(isHeld: boolean, launched = -Infinity) {
      generation++;
      held = isHeld;
      steamUiUp = false;
      launchedAt = launched;
    },
    /** Whether Loadkit holds the pin. */
    holding: () => held,
  };
}
