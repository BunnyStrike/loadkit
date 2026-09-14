import { execFile } from 'node:child_process';

/** Steam's own release value: appId 0 = "give input control back to whatever Steam would
 *  otherwise assign" (its own UI/menu), fired on quit so Steam Input doesn't stay pinned to an
 *  app that no longer exists. Documented via observed behaviour, not a Valve doc page — see the
 *  ticket's on-hardware measurement in the commit message for `steam://forceinputappid/<AppID>`
 *  itself. */
export const STEAM_FORCE_INPUT_RELEASE_URL = 'steam://forceinputappid/0';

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

export type ForceSteamInputVia = 'steam-cli' | 'open-external' | 'none';

export interface ForceSteamInputResult {
  ok: boolean;
  via: ForceSteamInputVia;
  error?: string;
}

export interface ForceSteamInputDeps {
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

/**
 * Fires a Steam Input force-apply target (either `steamForceInputPlan`'s own url, or the release
 * url on quit) at Steam. Never throws — this is called fire-and-forget from a startup timer, a
 * window `focus` handler, and `before-quit`, none of which may be blocked or crashed by a failed
 * OS call.
 *
 * Tries `steam -ifrunning <url>` first (the mechanism the ticket measured working); on failure,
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
