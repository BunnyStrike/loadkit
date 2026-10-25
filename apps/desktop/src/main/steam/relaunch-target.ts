import { parseLaunchArgs } from '../launch-args';
import type { SelfShortcut } from './self';

/**
 * How this Loadkit starts itself again: the DevTools relaunch, "Restart to update" and the helper that restarts Steam to change
 * its files (closed-changes-queue.ts / closed-changes-run.ts) all ask here, so they can never disagree.
 *
 * WHY. A mod's Steam tile runs Loadkit with `--play-mod=<id>` (mods/steam-tile.ts), and Steam then puts THAT tile's id in
 * `SteamAppId`. Relaunching through it (steam/relaunch.ts) starts the tile again, which presses Play on the mod unasked; and when
 * the change being made was removing that very tile, Steam has nothing to start and Loadkit never comes back. So a Loadkit started
 * with `--play-mod` never relaunches through `SteamAppId`: it goes through Loadkit's own Steam tile when there is one, and otherwise
 * starts the AppImage directly. `--play-mod` is never passed on to a relaunch either way.
 *
 * Started any other way (Loadkit's own tile, the desktop, a dev run) nothing changes: `SteamAppId` is Loadkit's own, or absent.
 */

const APP_ID = /^\d{1,10}$/;
/** What Steam sets for the tile it started a process from. A relaunch from a mod tile must not carry them: a Loadkit started
 *  directly with them would take that tile for its own. */
export const LAUNCH_TILE_ENV = ['SteamAppId', 'SteamGameId', 'SteamOverlayGameId'] as const;

export interface RelaunchTarget {
  /** The Steam app id to relaunch through (steam://rungameid), or null to start the AppImage directly. */
  steamAppId: string | null;
  /** Arguments for a direct relaunch: this start's own, without `--play-mod`. */
  args: string[];
  /** The environment to hand a relaunch. Unchanged unless this start came from a mod's tile; then that tile's ids are gone and
   *  `SteamAppId` is Loadkit's own (when it has a tile). */
  env: Record<string, string | undefined>;
}

/** Pure. `selfAppId` is asked only for a start from a mod tile (it reads Steam's shortcuts); a throw counts as "no tile". */
export function relaunchTarget(input: {
  platform: NodeJS.Platform;
  argv: readonly string[];
  env: Record<string, string | undefined>;
  selfAppId: () => string | null;
}): RelaunchTarget {
  const args = input.argv.slice(1).filter((a) => !a.startsWith('--play-mod'));
  const viaSteam = (id: string | null | undefined) => (input.platform === 'linux' && id && APP_ID.test(id) ? id : null);
  if (parseLaunchArgs([...input.argv]).playMod === undefined) {
    // Off Linux nothing relaunches through Steam: the updater (Squirrel.Mac) restarts the app itself, and steam/relaunch.ts's
    // wait-then-kill would take down the freshly updated Loadkit.
    return { steamAppId: viaSteam(input.env.SteamAppId), args, env: input.env };
  }
  let self: string | null = null;
  try {
    self = input.selfAppId();
  } catch {
    self = null;
  }
  const steamAppId = viaSteam(self);
  const env = { ...input.env };
  for (const key of LAUNCH_TILE_ENV) delete env[key];
  if (steamAppId) env.SteamAppId = steamAppId;
  return { steamAppId, args, env };
}

/** Effect: makes `env`'s tile ids match the target's, for a relaunch that inherits this process's environment (Electron's own
 *  relaunch, electron-updater's). No change for a start that did not come from a mod tile. */
export function adoptRelaunchEnv(env: Record<string, string | undefined>, target: RelaunchTarget): void {
  for (const key of LAUNCH_TILE_ENV) {
    const value = target.env[key];
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
}

/** Loadkit's own Steam tile's app id, from what findSelfShortcuts found (one per Steam user). Null when there is none, or when
 *  users' tiles disagree (which one Steam would start cannot be told). */
export function selfAppIdFrom(found: readonly Pick<SelfShortcut, 'gridId'>[]): string | null {
  const ids = new Set(found.map((s) => s.gridId));
  return ids.size === 1 ? [...ids][0] : null;
}
