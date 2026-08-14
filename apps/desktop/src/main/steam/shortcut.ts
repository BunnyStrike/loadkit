import type { AppEntry } from '../../shared/types';
import type { ShortcutEntry } from './vdf';
import { shortcutId } from './appid';
import { steamLaunchSpec } from './launch';

export function buildShortcutEntry(
  entry: AppEntry,
  _loadkitExe: string,
  platform: NodeJS.Platform,
  home: string,
  opts: { iconPath?: string; lastPlayTime?: Date } = {},
): ShortcutEntry {
  const { exe, launchOptions, startDir } = steamLaunchSpec(entry, platform, home);
  return {
    AppName: entry.name,
    Exe: exe,
    StartDir: startDir,
    LaunchOptions: launchOptions,
    appid: shortcutId(exe, entry.name),
    icon: opts.iconPath ?? '',
    IsHidden: false,
    AllowDesktopConfig: true,
    AllowOverlay: true,
    OpenVR: false,
    Devkit: false,
    DevkitOverrideAppID: false,
    LastPlayTime: opts.lastPlayTime ?? new Date(0),
  };
}

/** The shape `minecraft/tiles.ts`'s `tileShortcutSpec` produces. */
export interface TileSpec {
  name: string;
  exe: string;
  launchOptions: string;
  startDir: string;
}

/**
 * A Steam shortcut built from an already-resolved spec rather than from an AppEntry.
 *
 * `buildShortcutEntry` above derives exe/launchOptions/startDir by calling `steamLaunchSpec` on a
 * catalog entry, which is exactly right for a catalog app and cannot express a pinned Minecraft
 * tile: the tile is the Prism entry plus per-tile `--launch`/`--world` arguments and a name of the
 * player's choosing. `tileShortcutSpec` has already done that resolution.
 *
 * This deliberately does NOT open a second way to write shortcuts.vdf — it only builds the entry
 * record. `addEntry`/`writeShortcuts` remain the single write path, so the invariants documented
 * around `addToSteam` still hold.
 *
 * `appid` is derived from (exe, name) exactly as the catalog path does, so two tiles differing
 * only in launch options still get distinct ids via their distinct names.
 */
export function buildTileShortcutEntry(
  spec: TileSpec,
  opts: { iconPath?: string; lastPlayTime?: Date } = {},
): ShortcutEntry {
  return {
    AppName: spec.name,
    Exe: spec.exe,
    StartDir: spec.startDir,
    LaunchOptions: spec.launchOptions,
    appid: shortcutId(spec.exe, spec.name),
    icon: opts.iconPath ?? '',
    IsHidden: false,
    AllowDesktopConfig: true,
    AllowOverlay: true,
    OpenVR: false,
    Devkit: false,
    DevkitOverrideAppID: false,
    LastPlayTime: opts.lastPlayTime ?? new Date(0),
  };
}
