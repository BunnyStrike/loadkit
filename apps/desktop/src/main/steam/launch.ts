import { dirname, sep } from 'node:path';
import type { AppEntry } from '../../shared/types';
import { appImagePath } from '../installer/appimage';
import { assertFlatpakId } from '../installer/flatpak';
import { resolveSource } from '../installer/index';

export class NotImplementedError extends Error {
  constructor(platform: string) {
    super(`Launch not implemented for platform: ${platform} (Linux only this slice)`);
    this.name = 'NotImplementedError';
  }
}

// Chrome-flatpak kiosk args. Shared by the in-app launch AND the Steam shortcut
// (LaunchOptions) so they can't drift. Device-tunable; verified on a Deck/Bazzite box.
function chromeKioskArgs(url: string): string[] {
  return ['run', '--branch=stable', '--arch=x86_64', '--command=/app/bin/chrome',
    'com.google.Chrome', '--kiosk', '--start-fullscreen', url];
}

// Which command Steam should run for a shortcut. Dispatches on the entry's resolved source for
// THIS platform, because an installed app (flatpak/appimage) and a web entry need completely
// different shortcuts: before this branch existed every entry got the Chrome-kiosk spec, so
// adding an installed app to Steam wrote a shortcut that opened a browser at entry.url instead
// of the app.
//
// Goes through `resolveSource` (the same dispatcher `installer/index.ts` uses) rather than
// reading a top-level runnerType/installSource off `entry` — Task 7 removed those fields from
// the feed entirely, folding every app into `sources[]`. Reading `resolveSource` here instead
// of duplicating its logic is what keeps this file honest as sources[] grows more platforms.
//
// `home` is only used by the appimage branch (AppImages live under ~/Applications).
//
// `extraArgs` exists for Minecraft tiles: the shortcut launches Prism (the catalog entry)
// with `--launch <instance>` appended, so one tile boots straight into one world. Only the
// flatpak branch honours it; the others throw if given args they cannot express.
export function steamLaunchSpec(
  entry: AppEntry,
  platform: NodeJS.Platform,
  home: string,
  extraArgs: string[] = [],
): { exe: string; launchOptions: string; startDir: string } {
  if (platform !== 'linux') throw new NotImplementedError(platform);

  const source = resolveSource(entry, platform);

  if (source?.runnerType === 'flatpak') {
    const id = source.installSource;
    // Fail closed. Falling back to the Chrome spec is the original bug, and a shortcut that
    // silently opens a browser is worse than a visible error the operator can act on.
    if (!id) throw new Error(`flatpak entry "${entry.id}" has no installSource`);
    assertFlatpakId(id);
    // Same argv as runFlatpak() so the Steam shortcut and the in-app launch can't drift.
    const suffix = extraArgs.length > 0 ? ` ${extraArgs.join(' ')}` : '';
    return { exe: '/usr/bin/flatpak', launchOptions: `run -- ${id}${suffix}`, startDir: '/usr/bin/' };
  }

  if (source?.runnerType === 'appimage') {
    // extraArgs has nowhere to go here: an AppImage shortcut has no separate argv slot the way
    // flatpak's `run -- <id> <args>` does. Silently dropping them would ship a shortcut that
    // launches the app without its world/instance, failing at the player's machine instead of
    // at authoring time.
    if (extraArgs.length > 0) throw new Error(`extraArgs are only supported for flatpak entries, got ${entry.id}`);
    // appImagePath sanitizes the (catalog-supplied) name and verifies containment.
    const path = appImagePath(entry.name, home);
    return { exe: path, launchOptions: '', startDir: dirname(path) + sep };
  }

  // Web (Chrome-kiosk) entries: extraArgs would be silently swallowed by chromeKioskArgs, same
  // reasoning as the appimage branch above.
  if (extraArgs.length > 0) throw new Error(`extraArgs are only supported for flatpak entries, got ${entry.id}`);

  return {
    exe: '/usr/bin/flatpak',
    launchOptions: chromeKioskArgs(entry.url).join(' '),
    startDir: '/usr/bin/',
  };
}

export function launchExternal(
  entry: AppEntry,
  platform: NodeJS.Platform,
  spawn: (cmd: string, args: string[], opts: object) => unknown,
): void {
  if (platform !== 'linux') throw new NotImplementedError(platform);
  const child = spawn('/usr/bin/flatpak', chromeKioskArgs(entry.url), { detached: true, stdio: 'ignore' });
  if (child && typeof (child as { on?: unknown }).on === 'function') {
    (child as { on: (e: string, cb: (err: unknown) => void) => void }).on('error', (err) => {
      console.error('[loadkit] external launch failed', err);
    });
    (child as { unref?: () => void }).unref?.();
  }
}
