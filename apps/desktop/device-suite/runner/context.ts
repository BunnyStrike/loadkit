// What a scenario is handed, and the device's fixed locations. Every path on the device is here.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TEST_CHANNEL_FLAG, TEST_CHANNEL_NO_LAUNCH_FLAG } from '../../src/shared/test-channel';
import type { HelperClient } from './helper-client';
import type { Stats } from './measure';
import type { KnownFailure } from './results';
import type { LaunchSafety } from './scenarios/launch-safety';
import type { Ssh } from './ssh';

export type RealPad = { node: string; name: string; uniq: string };

/** What scenarios hand the report besides check results: the run summary's latency block and its skipped-models line. */
export type RunExtras = {
  latency?: { loadkit: Stats; steam: Stats };
  skippedModelsReason?: string;
};

export interface RunContext {
  h: HelperClient;
  ssh: Ssh;
  /** The fake pad's tag, for `pad.press` and friends. */
  tag: string;
  /** Which Steam pad model the suite's fake pad pretends to be; null until a scenario sets it. */
  steamModel: string | null;
  /** Every model Steam wraps in a virtual pad, when known per model (Task 1's facts); falls back to just `steamModel`. */
  steamModels?: string[];
  knownFailures: KnownFailure[];
  /** Check ids that were flaky in the last run (empty with `--no-upload` or offline). */
  previousFlaky: string[];
  artifactsDir: string;
  /** Real controllers found at preflight; the suite must not press them or be fooled by them. */
  realPads: RealPad[];
  /** Written by scenarios, read by the runner when it builds the summary; shared by every scenario's view of the run. */
  extras: RunExtras;
  /** Set by models and feel while they hold the launch lock: the tripwire their presses go through (scenarios/launch-safety.ts). */
  launchSafety?: LaunchSafety;
  /** Set by a scenario that keeps the helper's focus watch on for its whole run (handoffs, crash): the helpers below then leave it on. */
  focusWatching?: boolean;
  /** The run's `--only` entries (scenario ids or check-id prefixes); a scenario skips what they do not ask for. Undefined: everything. */
  only?: readonly string[];
}

const USER_DATA = '/home/deck/.config/@novalite/loadkit-desktop';
const HELPER_DIR = '/tmp/loadkit-device-suite';
const STEAM_ROOT = '/home/deck/.local/share/Steam';

export const DEVICE = {
  userData: USER_DATA,
  /** While this file exists in userData, Loadkit opens its test channel. */
  flagFile: `${USER_DATA}/${TEST_CHANNEL_FLAG}`,
  /** While this exists next to the flag file, Loadkit refuses every launch. The helper's `nolaunch.set` / `nolaunch.clear` make and remove it at this path. */
  noLaunchFile: `${USER_DATA}/${TEST_CHANNEL_NO_LAUNCH_FLAG}`,
  manualGamesFile: `${USER_DATA}/loadkit/manual-games.json`,
  /** Held for the length of a run; its presence refuses a second run. */
  lockFile: '/tmp/loadkit-device-suite.lock',
  helperDir: HELPER_DIR,
  helperEntry: `${HELPER_DIR}/helper.py`,
  sessionEnvScript: `${HELPER_DIR}/session-env.sh`,
  /** The symlink Steam's Loadkit tile launches; a run repoints it at the candidate. */
  appLink: '/home/deck/Loadkit-0.1.0.AppImage',
  /** Beside the link: what it pointed at before the run (install writes it, restoring the link removes it). A link left on a suite build is put right from this. */
  linkRecord: '/home/deck/Loadkit-0.1.0.AppImage.device-suite-original',
  /** Where a link goes when nothing recorded its original target: the standard install (the plan's own rule). */
  defaultLinkTarget: '/home/deck/Applications/Loadkit-x86_64.AppImage',
  applicationsDir: '/home/deck/Applications',
  /** The kernel's boot id: the flag files hold it, and Loadkit honours them only while it is this boot's. */
  bootIdFile: '/proc/sys/kernel/random/boot_id',
  steamRoot: STEAM_ROOT,
} as const;

/**
 * Command-line filters (regex), sent to the helper's `proc.find`. The helper's matcher is the authority: it
 * returns a process only when the pattern matches its command line AND the process is Steam's launcher
 * (`reaper`, `steam-launch-wrapper`), a Loadkit AppImage or its mount (`/tmp/.mount_Loadki*`), `python` running
 * `probe_game.py`, or a descendant of one of those. Someone's `readlink ~/Loadkit-0.1.0.AppImage` or
 * `tail -f probe_game.py` is never returned (and never signalled), whatever it says; shells and ssh wrappers are
 * skipped as well. See device/procs.py. So:
 *   LOADKIT_PROCESS: Loadkit's reaper/wrapper, AppImage runtime, main process (only its mount path shows) and Chromium children.
 *   GAME_PROCESS: any Steam launch (`reaper SteamLaunch AppId=`, Loadkit's own included) and the probe game.
 *   RUNNING_GAME_PROCESS: GAME_PROCESS without Loadkit's own launch. A Proton game that Steam runs under its runtime launcher
 *     (`steam-runtime-launch-client`, `steam-runtime-supervisor`, pressure-vessel; no `reaper` in the list) is found too, through
 *     the `SteamLaunch AppId=<id>` on that program's command line, and so is everything it started.
 */
export const LOADKIT_PROCESS = '--user-data-dir=\\S*loadkit-desktop|Loadkit-[^ ]*\\.AppImage|/tmp/\\.mount_[^ /]*/Loadkit( |$)';
export const GAME_PROCESS = 'SteamLaunch AppId=|probe_game\\.py';

/** Loadkit's own Steam shortcut: its app id, and the game id `steam://rungameid/` takes. */
export const LOADKIT_STEAM_APP_ID = '3219050300';
export const LOADKIT_RUNGAMEID_URL = 'steam://rungameid/13825715762712543232';
/**
 * gamescope's app id for Steam's own UI. Steam's Guide menu shows as this focused app over the same window and pid
 * (seen on the device, 2026-10-30): the window's own app comes back when the menu closes.
 */
export const STEAM_UI_APP = 769;
/**
 * `GAME_PROCESS` without Loadkit's own launch (`reaper SteamLaunch AppId=3219050300`, which it also
 * matches): use this wherever a scenario needs "a game is running". It has a negative lookahead,
 * so the helper must match with Python `re`, not grep or fnmatch. Cleanup keeps `GAME_PROCESS`, which stops everything.
 */
export const RUNNING_GAME_PROCESS = `SteamLaunch AppId=(?!${LOADKIT_STEAM_APP_ID}\\b)|probe_game\\.py`;

/** The helper's watchdog restores the device if no request arrives for this long. */
export const WATCHDOG_GRACE_MS = 60_000;
/** The runner re-arms this often, so a quiet scenario is not mistaken for a dead runner. */
export const WATCHDOG_KEEPALIVE_MS = 15_000;

/** A scenario that has not finished by then fails with `<id>.timeout`; a `Scenario` can ask for longer or shorter. */
export const DEFAULT_SCENARIO_TIMEOUT_MS = 10 * 60_000;

/**
 * Where runs write reports and captures. Captures are large, so point DEVICE_SUITE_OUTPUT_ROOT at a
 * roomy drive; without it they go to ~/loadkit-device-suite.
 */
export function outputRoot(env: Record<string, string | undefined> = process.env): string {
  return env.DEVICE_SUITE_OUTPUT_ROOT || join(homedir(), 'loadkit-device-suite');
}
