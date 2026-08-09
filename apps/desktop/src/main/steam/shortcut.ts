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
