import { spawn as nodeSpawn } from 'node:child_process';

/**
 * Relaunching Loadkit THROUGH Steam after an update, instead of relaunching ourselves.
 *
 * WHY. In SteamOS Game Mode Loadkit is a Steam shortcut, and everything that makes it work
 * there comes from Steam having launched it: `SteamAppId` in the environment drives the
 * `steam://forceinputappid` call that gives the app a controller (src/main/steam/force-input.ts),
 * and gamescope presents only what Steam launched. electron-updater's own relaunch
 * (`quitAndInstall(_, isForceRunAfter = true)`, or the default non-silent path) starts the new
 * AppImage as a plain child process — outside Steam. Measured behaviour of that on the Steam
 * Machine: the window is never shown in Game Mode and the pad is dead. So when Steam launched
 * us, "Restart to update" must quit WITHOUT self-relaunch and ask Steam to start us again.
 *
 * HOW, and what the first hardware run taught (2026-09-07, 0.1.26 → 0.1.27 on the Steam
 * Machine). The request is `steam -ifrunning steam://rungameid/<AppId>` — the same command
 * family as the force-input fix, proven on hardware. Two things about WHEN it is sent:
 *
 * 1. It must arrive AFTER our process is gone. While the app is still alive Steam treats the
 *    URL as "bring it to the front" and starts nothing. The first version slept a fixed 5 s;
 *    the app took more than 30 s to exit after the install, so the request landed on a
 *    still-running app and did nothing. Now the relauncher WAITS for our pid (and for any
 *    `Loadkit` process) to disappear, up to a cap, then settles briefly, then asks. The second
 *    run (2026-09-08) showed the app can fail to exit AT ALL after the install (stuck in
 *    Chromium's shutdown, SIGKILL needed), so past the cap the relauncher kills what is left
 *    before asking — a black screen for the cap's length is the worst case, not forever.
 * 2. It must OUTLIVE our process tree. A detached `sh` child of the app is still inside the
 *    process group Steam's launch wrapper tears down on exit, so it died with us and nothing
 *    reached Steam (no launch line in Steam's own logs). So the relauncher is started as a
 *    transient user service through `systemd-run --user`, which lives under the user's
 *    systemd, not under Steam. A detached shell remains only as the fallback when systemd-run
 *    is missing or refuses (a distro without a user manager) — it can still work when the
 *    launch wrapper is lenient, and it costs nothing when it is not.
 *
 * 3. It must be able to REACH Steam. A `systemd-run --user` unit runs with the user manager's
 *    environment, NOT ours — so `DISPLAY`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS` and the
 *    Steam runtime vars the `steam` CLI needs to hand a URL to the already-running Steam are
 *    simply absent, and `steam -ifrunning` silently does nothing (measured on the Steam Machine,
 *    0.1.31 → 0.1.32, 2026-09-08: the app died on schedule but never came back; the relaunch line
 *    ran in a stripped unit). The live app CAN reach Steam — that is how `steam://forceinputappid`
 *    fires — so the relauncher forwards the app's own environment into the unit via `--setenv`.
 *    The detached-shell fallback already inherits it (it is our child), which is why the fallback
 *    would have worked all along; the fix is getting that same environment into the unit we
 *    prefer.
 *
 * WHICH app id is steam/relaunch-target.ts's call, not `SteamAppId` read directly: a Loadkit started
 * from a mod's Steam tile has that tile's id there, and must come back through its own tile instead.
 */

/** Upper bound on how long the relauncher waits for the app to exit before it ENDS it. The
 *  second hardware run (0.1.29 → 0.1.30, 2026-09-08) showed the app can sit in Chromium's
 *  shutdown indefinitely after a successful install — SIGTERM ignored, SIGKILL needed — and a
 *  relaunch request on a live process is a no-op, so waiting longer only means a longer black
 *  screen. The app's own exit watchdog (src/main/exit-watchdog.ts) normally ends it at 10 s; this
 *  is the outer guard for when even that did not run. */
export const RELAUNCH_MAX_WAIT_S = 45;

/** Pause after the last Loadkit process is gone, so electron-updater's in-place file move and
 *  Steam's own end-of-session bookkeeping have both landed before the launch request. */
export const RELAUNCH_SETTLE_S = 3;

/** The environment the relauncher's `steam` invocation needs to reach the already-running Steam.
 *  Exact keys first (session/display/dbus/runtime), then any key matching one of the prefixes
 *  (the Steam runtime and compositor vars, whose exact names vary by SteamOS build). Only keys
 *  actually present in the forwarded environment become `--setenv` args — an absent one is
 *  skipped, never forwarded empty. Kept to what the handoff needs, not the whole 100-var
 *  environment, so the unit's argv stays legible in the journal. */
export const RELAUNCH_ENV_KEYS = [
  'HOME', 'PATH', 'USER', 'LOGNAME',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY',
  'XDG_RUNTIME_DIR', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME',
  'DBUS_SESSION_BUS_ADDRESS',
] as const;

const RELAUNCH_ENV_PREFIXES = ['STEAM', 'Steam', 'SDL_', 'GAMESCOPE', 'XDG_'];

/** `--setenv=KEY=VALUE` args for the forwarded environment, deterministic order (the fixed list
 *  above, then prefix-matched keys sorted). Pure. Values pass through verbatim — these become
 *  argv entries to `systemd-run`, never a shell word, so an `=` or a space in a value is safe. */
export function envSetenvArgs(env: Record<string, string | undefined>): string[] {
  const chosen = new Set<string>();
  for (const k of RELAUNCH_ENV_KEYS) if (env[k] !== undefined) chosen.add(k);
  const prefixed = Object.keys(env)
    .filter((k) => !chosen.has(k) && env[k] !== undefined && RELAUNCH_ENV_PREFIXES.some((p) => k.startsWith(p)))
    .sort();
  return [...chosen, ...prefixed].map((k) => `--setenv=${k}=${env[k] as string}`);
}

/** The 64-bit game id Steam uses for a NON-STEAM shortcut, from its 32-bit app id.
 *
 *  This distinction is why the relaunch never worked. `steam://forceinputappid/<id>` takes the
 *  32-bit app id (measured working since 2026-09-04), so `steam://rungameid/` was given the same
 *  number — but rungameid addresses a *game id*, and for a non-Steam shortcut that is
 *  `(appId << 32) | 0x02000000`. Steam therefore had no game under `rungameid/3219050300` and
 *  silently did nothing, every time, for reasons entirely separate from the environment and exit
 *  bugs fixed alongside it.
 *
 *  Ground truth, read off the Steam Machine's own journal while it launched this shortcut:
 *  `Adding process 6194 for gameID 13825715762712543232` — and
 *  `(3219050300 << 32) | 0x02000000 === 13825715762712543232` exactly.
 *
 *  BigInt, not Number: the result is ~1.38e19, far past `Number.MAX_SAFE_INTEGER` (~9.0e15), so
 *  computing this in floating point would silently produce a wrong id. */
export function steamNonSteamGameId(appId: string): string | null {
  if (!/^\d{1,10}$/.test(appId)) return null;
  const id = BigInt(appId);
  // A shortcut's app id is a non-zero unsigned 32-bit value; anything else is not one of ours.
  if (id <= 0n || id > 0xffffffffn) return null;
  return ((id << 32n) | 0x02000000n).toString();
}

/** The launch URL for our shortcut. Refuses anything that is not a plausible 32-bit app id rather
 *  than interpolating it into a shell. */
export function steamRunGameUrl(appId: string): string | null {
  const gameId = steamNonSteamGameId(appId);
  return gameId === null ? null : `steam://rungameid/${gameId}`;
}

/** The shell program the relauncher runs. Pure. `pid` is OUR main-process pid; `processName`
 *  is what `pgrep -x` should also wait on (the AppImage's process name), so a pid the shell
 *  cannot see (a pid namespace between us and the user session) still degrades to "wait until
 *  no Loadkit is running" rather than firing early. */
export function steamRelaunchScript(
  appId: string,
  pid: number,
  opts: { processName?: string; maxWaitSeconds?: number; settleSeconds?: number } = {},
): string | null {
  const url = steamRunGameUrl(appId);
  if (!url || !Number.isInteger(pid) || pid <= 0) return null;
  const name = (opts.processName ?? 'Loadkit').replace(/[^A-Za-z0-9._-]/g, '');
  const maxWait = Math.max(1, Math.floor(opts.maxWaitSeconds ?? RELAUNCH_MAX_WAIT_S));
  const settle = Math.max(0, Math.floor(opts.settleSeconds ?? RELAUNCH_SETTLE_S));
  // After the cap, anything still running is the stuck old process: SIGKILL it (our pid and
  // any process with the app's name — nothing new can have been launched yet), give the
  // launch wrapper a moment to notice, THEN ask Steam. `pkill -x` matches the exact name only.
  return (
    `i=0; while { kill -0 ${pid} 2>/dev/null || pgrep -x ${name} >/dev/null 2>&1; } && [ $i -lt ${maxWait} ]; ` +
    `do sleep 1; i=$((i+1)); done; ` +
    `if kill -0 ${pid} 2>/dev/null || pgrep -x ${name} >/dev/null 2>&1; then ` +
    `kill -KILL ${pid} 2>/dev/null; pkill -KILL -x ${name} 2>/dev/null; sleep 2; fi; ` +
    `sleep ${settle}; exec steam -ifrunning "${url}"`
  );
}

export interface RelaunchCommand { file: string; args: string[] }

/** The two ways to start the script, in preference order. Pure. `setenvArgs` are `--setenv=K=V`
 *  entries (see envSetenvArgs) spliced into the systemd unit so it can reach Steam; the detached
 *  shell fallback inherits our environment as our child and needs none. */
export function steamRelaunchCommands(
  appId: string,
  pid: number,
  unitSuffix: string,
  opts?: Parameters<typeof steamRelaunchScript>[2],
  setenvArgs: string[] = [],
): { primary: RelaunchCommand; fallback: RelaunchCommand } | null {
  const script = steamRelaunchScript(appId, pid, opts);
  if (!script) return null;
  const suffix = unitSuffix.replace(/[^A-Za-z0-9._-]/g, '') || 'x';
  return {
    // `--collect` so a failed unit does not linger in `systemctl --user` forever; `--quiet` so
    // the "Running as unit …" line does not end up in whatever captured our stdout. `--setenv`s
    // go before the command so the forwarded environment is set for `/bin/sh` and its `steam`.
    primary: { file: 'systemd-run', args: ['--user', '--collect', '--quiet', `--unit=loadkit-relaunch-${suffix}`, ...setenvArgs, '/bin/sh', '-c', script] },
    fallback: { file: 'sh', args: ['-c', script] },
  };
}

export interface RelaunchChild {
  unref(): void;
  on(event: 'error' | 'exit', cb: (arg: unknown) => void): unknown;
}

export interface SteamRelaunchDeps {
  spawn: (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => RelaunchChild;
  pid: number;
  now: () => number;
  /** The app's own environment, forwarded into the systemd unit so its `steam` call can reach the
   *  running Steam. Defaults to `process.env`; injectable so a test need not mutate the real one. */
  env: Record<string, string | undefined>;
  log?: (message: string) => void;
}

const defaultDeps = (): SteamRelaunchDeps => ({
  spawn: (f, a, o) => nodeSpawn(f, a, o),
  pid: process.pid,
  now: () => Date.now(),
  env: process.env,
});

/**
 * Effect: start the relauncher. Tries the systemd transient service first; if that spawn fails
 * outright (ENOENT) or exits non-zero (no user manager, D-Bus refused), starts the detached
 * shell instead. Never throws — a failure here must not turn an update-in-progress into a stuck
 * app; the caller gets `false` and the update still applies on quit exactly as it would have
 * without this feature. Returns true when SOMETHING was started; which one, and any fallback,
 * goes to `deps.log`.
 */
export function scheduleSteamRelaunch(appId: string, override: Partial<SteamRelaunchDeps> = {}): boolean {
  const deps: SteamRelaunchDeps = { ...defaultDeps(), ...override };
  const cmds = steamRelaunchCommands(appId, deps.pid, String(deps.now()), undefined, envSetenvArgs(deps.env));
  if (!cmds) return false;
  const opts = { detached: true as const, stdio: 'ignore' as const };
  const startFallback = (why: string): boolean => {
    deps.log?.(`[loadkit] steam relaunch: systemd-run ${why}; using a detached shell instead`);
    try {
      deps.spawn(cmds.fallback.file, cmds.fallback.args, opts).unref();
      return true;
    } catch {
      return false;
    }
  };
  try {
    const child = deps.spawn(cmds.primary.file, cmds.primary.args, opts);
    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      startFallback(`failed to start (${String((err as Error)?.message ?? err)})`);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      if (code !== 0 && code !== null) startFallback(`exited ${String(code)}`);
    });
    child.unref();
    deps.log?.('[loadkit] steam relaunch scheduled as a transient user service');
    return true;
  } catch (err) {
    return startFallback(`threw (${String((err as Error)?.message ?? err)})`);
  }
}
