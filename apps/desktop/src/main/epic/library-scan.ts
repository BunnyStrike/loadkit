import { join } from 'node:path';
import type { InstalledGame } from '../../shared/types';

export type { InstalledGame };

/** Injected filesystem + environment access for the Epic (Legendary) scanner. Deliberately
 *  narrower than the Steam scanner's ScanDeps (no readDir — Legendary's `installed.json` is a
 *  single JSON object keyed by app_name, not a directory of per-game manifest files), plus
 *  `homeDir`/`env` since candidate paths depend on $HOME and two environment overrides. */
export interface EpicScanDeps {
  readFile: (p: string) => string;
  exists: (p: string) => boolean;
  homeDir: () => string;
  appDataDir?: () => string;
  env: (k: string) => string | undefined;
}

/** One record from Legendary's installed.json, per the `InstalledGame` dataclass
 *  (legendary/models/game.py) and Heroic's independently-sourced `InstalledJsonMetadata`.
 *  Only the fields this scanner actually reads are declared; everything else in the real file
 *  (base_urls, egl_guid, install_size, ...) passes through untouched. */
interface LegendaryInstalledRecord {
  app_name?: string;
  title?: string;
  install_path?: string;
  [key: string]: unknown;
}

/** The standalone Legendary config directory, honoring the same override priority as
 *  Legendary's own source (legendary/lfs/lgndry.py): LEGENDARY_CONFIG_PATH, then
 *  $XDG_CONFIG_HOME/legendary, then ~/.config/legendary. */
function standaloneConfigDir(deps: EpicScanDeps): string {
  const override = deps.env('LEGENDARY_CONFIG_PATH');
  if (override) return override;
  const xdg = deps.env('XDG_CONFIG_HOME');
  if (xdg) return join(xdg, 'legendary');
  return join(deps.homeDir(), '.config', 'legendary');
}

/** Every directory that might hold a Legendary `installed.json`, in the order a record from
 *  that location should win a de-dupe tie: standalone Legendary first, then Heroic
 *  (AppImage/native), then Heroic (Flatpak, e.g. the Deck's Discover-store install). Heroic
 *  deliberately does not share Legendary's config directory (its own source comment: "so
 *  user-made changes to Legendary's main config file don't affect us"), so both must be
 *  checked — a user can have either or both. */
export function candidateDirs(deps: EpicScanDeps): string[] {
  const home = deps.homeDir();
  const appData = deps.appDataDir?.() ?? join(home, '.config');
  return [...new Set([
    standaloneConfigDir(deps),
    join(appData, 'heroic', 'legendaryConfig', 'legendary'),
    join(home, '.config', 'heroic', 'legendaryConfig', 'legendary'),
    join(home, '.var', 'app', 'com.heroicgameslauncher.hgl', 'config', 'heroic', 'legendaryConfig', 'legendary'),
  ])];
}

/** The Heroic config roots (the `heroic` directory holding `legendaryConfig/` and `GamesConfig/`),
 *  derived from the Heroic entries of candidateDirs. Excludes standalone Legendary. */
export function heroicConfigRoots(deps: EpicScanDeps): string[] {
  const standalone = standaloneConfigDir(deps);
  return candidateDirs(deps)
    .filter(dir => dir !== standalone)
    .map(dir => join(dir, '..', '..'));
}

/** Parse one installed.json-shaped file into its raw records. Never throws: a missing file
 *  contributes nothing, and malformed JSON is treated the same way Heroic's own reader treats
 *  it ("Corrupted installed.json file, cannot load installed games" — log and degrade to
 *  empty, not crash). */
function readRecords(path: string, deps: EpicScanDeps): LegendaryInstalledRecord[] {
  if (!deps.exists(path)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(deps.readFile(path));
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  return Object.values(parsed as Record<string, unknown>) as LegendaryInstalledRecord[];
}

/** One record -> InstalledGame, or null if it can't be trusted: not an object at all (a
 *  partial/corrupted-but-still-valid-JSON write can leave `null` or a scalar at a key — Object
 *  .values doesn't filter those out), missing app_name/install_path (the two fields the type
 *  requires), or an install_path that no longer exists on disk (the game was uninstalled but
 *  the manifest wasn't cleaned up — mirrors the Steam scanner's same check on installdir). */
function toInstalledGame(record: LegendaryInstalledRecord, deps: EpicScanDeps): InstalledGame | null {
  if (typeof record !== 'object' || record === null) return null;
  const appId = record.app_name;
  const installDir = record.install_path;
  if (!appId || !installDir) return null;
  if (!deps.exists(installDir)) return null;
  return { appId, name: record.title ?? appId, installDir, store: 'epic' };
}

/** Enumerate installed Epic games via Legendary's installed.json, across every location it or
 *  Heroic might use. Never throws — a location that's absent or unreadable contributes nothing
 *  rather than aborting the whole scan. Locations are merged (not first-wins-only), so a user
 *  with both standalone Legendary and Heroic installed isn't half-scanned; a game present in
 *  more than one location is de-duped by app_name, keeping whichever copy was found first
 *  (standalone Legendary, then Heroic AppImage/native, then Heroic Flatpak). Within a location,
 *  `third-party-installed.json` (non-Epic titles Heroic/Legendary track the same way) is merged
 *  in alongside the main installed.json. */
export function scanEpicGames(deps: EpicScanDeps): InstalledGame[] {
  const games: InstalledGame[] = [];
  const seen = new Set<string>();

  for (const dir of candidateDirs(deps)) {
    for (const file of ['installed.json', 'third-party-installed.json']) {
      for (const record of readRecords(join(dir, file), deps)) {
        const game = toInstalledGame(record, deps);
        if (!game || seen.has(game.appId)) continue;
        seen.add(game.appId);
        games.push(game);
      }
    }
  }

  return games.sort((a, b) => a.name.localeCompare(b.name));
}
