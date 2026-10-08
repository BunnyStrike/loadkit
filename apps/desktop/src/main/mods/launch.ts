import type { ModRelease } from '../../shared/mods';
import type { ModInstallation } from './installation';
export type ModRouteStatus =
  | { supported: false; reason: string }
  | {
      supported: true;
      evidenceId: string;
      engineSha256: string;
      kind: 'windows-goldsrc' | 'steam-proton';
    };
/** No platform evidence has passed the gameplay/lifetime gate yet. Never infer compatibility
 * from the host architecture or reuse a GOG-owned Proton prefix for a Steam installation. */
export async function inspectModRoute(
  _install: ModInstallation,
  _release: ModRelease,
  platform: NodeJS.Platform = process.platform,
): Promise<ModRouteStatus> {
  if (platform === 'darwin')
    return {
      supported: false,
      reason: 'This release uses Windows game libraries. A compatible Mac version has not been verified.',
    };
  if (platform === 'linux')
    return {
      supported: false,
      reason:
        'SteamOS support is awaiting a verified Windows Half-Life installation and Steam compatibility setup.',
    };
  if (platform === 'win32')
    return {
      supported: false,
      reason: 'Windows support is awaiting gameplay and safe launch verification for this Half-Life version.',
    };
  return { supported: false, reason: 'They Hunger is not supported on this system yet.' };
}
