import os from 'node:os';
import { readFileSync } from 'node:fs';
import type { OSPlatform, PlatformInfo, DeviceClassSlug } from '../shared/types';

// Single source of truth for the two Deck APU strings — `isSteamDeck` (any Deck) and
// `detectDeviceClass` (WHICH Deck) used to each hardcode their own copy, which a future edit
// to one could silently desync from the other. DECK_CPU_MODELS is derived FROM these, not
// declared independently.
const DECK_LCD_APU = 'AMD Custom APU 0405';
const DECK_OLED_APU = 'AMD Custom APU 0932';
const DECK_CPU_MODELS = [DECK_LCD_APU, DECK_OLED_APU];

/** DMI product_name → device class. Values are read from real hardware only;
 *  do not guess. "Fremont" was confirmed on 2026-07-28. An unmapped machine
 *  correctly falls through to generic-linux. */
const DMI_DEVICE_CLASSES: Record<string, DeviceClassSlug> = {
  'Fremont': 'steam-machine',
};

function toOS(platform: NodeJS.Platform): OSPlatform {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return 'linux';
}

export function detectDeviceClass(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  cpus: { model: string }[],
  dmiProductName: string | null,
): DeviceClassSlug {
  if (platform !== 'linux') return 'generic-desktop';
  if (cpus.some((c) => c.model.includes(DECK_LCD_APU))) return 'steamdeck-lcd';
  if (cpus.some((c) => c.model.includes(DECK_OLED_APU))) return 'steamdeck-oled';
  if (dmiProductName && DMI_DEVICE_CLASSES[dmiProductName]) return DMI_DEVICE_CLASSES[dmiProductName];
  if ((env['LOADKIT_OS_ID'] ?? '').toLowerCase() === 'bazzite') return 'bazzite-desktop';
  return 'generic-linux';
}

/** Reads the DMI product name on Linux; null anywhere it is unavailable. */
export function readDmiProductName(): string | null {
  try {
    return readFileSync('/sys/class/dmi/id/product_name', 'utf-8').trim() || null;
  } catch {
    return null;
  }
}

/** SteamOS Game Mode: the gamescope session, which (among other things) starts Steam again whenever it exits. */
export function isGameModeSession(env: Record<string, string | undefined>): boolean {
  return env['XDG_CURRENT_DESKTOP'] === 'gamescope';
}

export function detectPlatform(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  cpus: { model: string }[],
  primaryDisplay: { size: { width: number; height: number } },
  dmiProductName: string | null,
): PlatformInfo {
  const osName = toOS(platform);
  const isSteamDeck = osName === 'linux'
    && cpus.some((c) => DECK_CPU_MODELS.some((m) => c.model.includes(m)));
  const isGameMode = isGameModeSession(env);
  const deviceClass = detectDeviceClass(platform, env, cpus, dmiProductName);
  return { os: osName, nodePlatform: platform, isSteamDeck, isGameMode, deviceClass,
    screen: { width: primaryDisplay.size.width, height: primaryDisplay.size.height } };
}

export async function getPlatformInfo(): Promise<PlatformInfo> {
  const { screen } = await import('electron');
  return detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay(), readDmiProductName());
}
