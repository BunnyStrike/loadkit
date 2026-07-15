import os from 'node:os';
import type { OSPlatform, PlatformInfo } from '../shared/types';

const DECK_CPU_MODELS = ['AMD Custom APU 0405', 'AMD Custom APU 0932'];

function toOS(platform: NodeJS.Platform): OSPlatform {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return 'linux';
}

export function detectPlatform(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  cpus: { model: string }[],
  primaryDisplay: { size: { width: number; height: number } },
): PlatformInfo {
  const osName = toOS(platform);
  const isSteamDeck = osName === 'linux'
    && cpus.some((c) => DECK_CPU_MODELS.some((m) => c.model.includes(m)));
  const isGameMode = env['XDG_CURRENT_DESKTOP'] === 'gamescope';
  return { os: osName, isSteamDeck, isGameMode,
    screen: { width: primaryDisplay.size.width, height: primaryDisplay.size.height } };
}

export async function getPlatformInfo(): Promise<PlatformInfo> {
  const { screen } = await import('electron');
  return detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay());
}
