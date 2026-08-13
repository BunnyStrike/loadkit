import type { InstalledGame } from '../../shared/types';

export type GameLaunch = { ok: true; url: string } | { ok: false; reason: 'unsupported-store' };

/** A protocol URL that launches an installed game via the OS (mode-agnostic). */
export function gameLaunchSpec(installed: Pick<InstalledGame, 'store' | 'appId'>): GameLaunch {
  switch (installed.store) {
    case 'steam':
      return { ok: true, url: `steam://rungameid/${installed.appId}` };
    case 'epic':
      return { ok: true, url: `heroic://launch?appName=${encodeURIComponent(installed.appId)}&runner=legendary` };
    default:
      return { ok: false, reason: 'unsupported-store' };
  }
}
