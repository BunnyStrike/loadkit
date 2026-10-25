import { dirname } from 'node:path';
import type { ModRelease } from '../../shared/mods';
import type { AppEntry } from '../../shared/types';
import type { ShortcutEntry } from './vdf';
import { shortcutId } from './appid';
import { steamLaunchSpec } from './launch';

// AllowDesktopConfig: true below is correct for BOTH shapes this file builds — a catalog app
// (buildShortcutEntry) and a Minecraft tile (buildTileShortcutEntry) — because both are real
// mouse-driven launchers (e.g. Prism Launcher is a Qt app) where "Use Desktop Configuration in
// Launcher" is exactly what the operator wants: control the launcher UI with mouse/keyboard, then
// let Steam Input's in-game controller layout take over once the actual game starts.
//
// Loadkit's OWN Steam entry must NOT make that same choice, for the opposite reason: Loadkit
// itself IS the thing the controller needs to drive. Measured 2026-09-0x on a Valve Steam Machine
// with a Steam Controller: Steam assigns `AllowDesktopConfig = 1` to a non-Steam shortcut by
// default and keeps the desktop layout active until Steam's in-game handshake (the overlay
// attaching) fires — which never happens for Electron. Result: the desktop layout stays active
// forever, so every button/trigger becomes a mouse/keyboard event and NO input ever reaches the
// emulated `Microsoft X-Box 360 pad` devices (confirmed: zero button/HAT events captured at the
// kernel level during a full d-pad/A/LB/RB sequence).
//
// Loadkit now writes entries that run ITSELF in exactly one place: buildModTileEntry (below), a mod's own tile, which sets
// `AllowDesktopConfig: false` for the reason above. Do NOT route such an entry through buildShortcutEntry/buildTileShortcutEntry,
// whose `true` is correct for their callers and would silently reintroduce this exact bug. (Loadkit's own tile for Loadkit
// itself is still added by hand in Steam; `self.ts`'s `findSelfShortcuts` only READS shortcuts.vdf.)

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

/**
 * A mod's own Steam tile: it runs Loadkit itself (the stable AppImage) with `--play-mod=<id>`, which opens the mod's page and
 * presses Play. `AllowDesktopConfig` is FALSE here, unlike the tiles above: Loadkit is the thing the controller must drive (see
 * the note at the top of this file), so Steam's desktop layout must not stay on. Closed-changes refuses any tile that gets this wrong.
 * `Exe` is written as the plain path, as for Loadkit's other entries, and `appImagePath` must be the stable name.
 */
export function buildModTileEntry(release: ModRelease, appImagePath: string): ShortcutEntry {
  return {
    AppName: release.title,
    Exe: appImagePath,
    StartDir: `${dirname(appImagePath)}/`,
    LaunchOptions: `--play-mod=${release.modId}`,
    appid: shortcutId(appImagePath, release.title),
    icon: '',
    IsHidden: false,
    AllowDesktopConfig: false,
    AllowOverlay: true,
    OpenVR: false,
    Devkit: false,
    DevkitOverrideAppID: false,
    LastPlayTime: new Date(0),
  };
}
