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

export type LaunchGameResult = { ok: boolean; reason?: 'unsupported-store' | 'open-failed' };

/** The `loadkit:launchGame` IPC handler's actual logic, factored out (same shape as
 *  steamLaunchSpec/launchExternal in ../steam/launch.ts) so it's unit-testable without an
 *  Electron process: `openExternal` is `shell.openExternal` injected by the caller, not
 *  imported directly, since 'electron' is not loadable in a plain vitest process. An
 *  unsupported store never reaches `openExternal` at all; a rejecting `openExternal` (no OS
 *  handler registered for the protocol, e.g. Heroic not installed) is reported as
 *  'open-failed' rather than throwing out of the IPC call. */
export async function launchGame(
  installed: Pick<InstalledGame, 'store' | 'appId'>,
  openExternal: (url: string) => Promise<void>,
): Promise<LaunchGameResult> {
  const spec = gameLaunchSpec(installed);
  if (!spec.ok) return { ok: false, reason: spec.reason };
  try {
    await openExternal(spec.url);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'open-failed' };
  }
}
