import { join } from 'node:path';

export type PrismRunner = 'flatpak' | 'brew' | 'winget';

/** Where Prism keeps its data, which depends on HOW it was installed, not only on the OS.
 *  Loadkit installed Prism, so the caller knows the runnerType from the catalog row and
 *  passes it — we never probe. A flatpak's data is relocated under ~/.var/app (the same
 *  sandbox relocation that hid Heroic's Legendary config), so guessing from platform alone
 *  is wrong on exactly the device this feature targets. */
export function prismDataDir(platform: NodeJS.Platform, home: string, runner: PrismRunner): string {
  if (platform === 'linux' && runner === 'flatpak') {
    // UNVERIFIED — Task 0b is blocked and must run on hardware. A flatpak's data is
    // relocated under ~/.var/app (the sandbox relocation that once hid Heroic's Legendary
    // config somewhere no documentation predicted), so this assumption must be confirmed.
    return join(home, '.var', 'app', 'org.prismlauncher.PrismLauncher', 'data', 'PrismLauncher');
  }
  if (platform === 'darwin' && runner === 'brew') {
    return join(home, 'Library', 'Application Support', 'PrismLauncher');
  }
  if (platform === 'win32' && runner === 'winget') {
    // UNVERIFIED — no Windows hardware. Task 8 must not claim Windows works.
    return join(home, 'AppData', 'Roaming', 'PrismLauncher');
  }
  throw new Error(`no Prism data dir for ${platform} installed via ${runner}`);
}

export function prismInstancesDir(dataDir: string): string {
  return join(dataDir, 'instances');
}
