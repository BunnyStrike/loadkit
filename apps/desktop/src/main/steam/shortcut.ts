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
// HOWEVER: as of this fix there is no code path where Loadkit writes its own shortcut entry.
// `self.ts`'s `findSelfShortcuts` only READS shortcuts.vdf (for refreshSelfArtwork's icon/grid-art
// backfill); RUNBOOK.md's "Loadkit's own Steam tile" section has the operator add it manually as a
// non-Steam game through Steam's own UI, which is how AllowDesktopConfig actually gets set for
// that entry today. So there is nothing here to flip to `false` — if a future change adds a
// genuine "add Loadkit to Steam" write path, it MUST set `AllowDesktopConfig: false` there (do NOT
// route it through buildShortcutEntry/buildTileShortcutEntry, whose `true` is correct for their
// existing callers and would silently reintroduce this exact bug for Loadkit's own tile).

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
