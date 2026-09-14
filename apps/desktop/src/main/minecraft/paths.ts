import { join } from 'node:path';

export type PrismRunner = 'flatpak' | 'brew' | 'winget';

/** Where Prism keeps its data, which depends on HOW it was installed, not only on the OS.
 *  Loadkit installed Prism, so the caller knows the runnerType from the catalog row and
 *  passes it — we never probe. A flatpak's data is relocated under ~/.var/app (the same
 *  sandbox relocation that hid Heroic's Legendary config), so guessing from platform alone
 *  is wrong on exactly the device this feature targets. */
export function prismDataDir(platform: NodeJS.Platform, home: string, runner: PrismRunner): string {
  if (platform === 'linux' && runner === 'flatpak') {
    // VERIFIED on hardware 2026-08-13 — the Steam Machine, Prism Launcher 11.0.3 installed as a
    // flatpak from Flathub (`user` scope, not system). `flatpak list --app` reports the id below,
    // and the operator's real instances sit exactly here. The sandbox relocation under ~/.var/app
    // is what made this worth confirming rather than guessing: the same relocation once hid
    // Heroic's Legendary config somewhere no documentation predicted.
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

/** Confirmed on hardware alongside `prismDataDir` — the operator's instances live directly here,
 *  next to Prism's own `instgroups.json`.
 *
 *  Instance directory names are USER-FACING STRINGS, not slugs: the real device holds `26.2` and
 *  `26.2(1)`, Prism's auto-suffix for a duplicate name. So anything that reads this directory must
 *  treat an entry as an opaque name — never interpolate one into a shell command unquoted, and
 *  never assume it is safe as a filename fragment elsewhere. */
export function prismInstancesDir(dataDir: string): string {
  return join(dataDir, 'instances');
}
