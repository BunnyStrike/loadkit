import type { AppEntry } from '../../shared/types';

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

export function steamLaunchSpec(entry: AppEntry, platform: NodeJS.Platform): { exe: string; launchOptions: string } {
  if (platform === 'linux') {
    return { exe: '/usr/bin/flatpak', launchOptions: chromeKioskArgs(entry.url).join(' ') };
  }
  throw new NotImplementedError(platform);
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
