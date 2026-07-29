import os from 'node:os';
import { readFileSync } from 'node:fs';
import type { OSPlatform, PlatformInfo, DeviceClassSlug } from '../shared/types';

const DECK_CPU_MODELS = ['AMD Custom APU 0405', 'AMD Custom APU 0932'];
const DECK_LCD_APU = 'AMD Custom APU 0405';
const DECK_OLED_APU = 'AMD Custom APU 0932';

/** DMI product_name → device class. The Steam Machine's real value is UNKNOWN until read
 *  off the hardware (see the checkpoint-1 plan, Task 13). Do not guess entries here —
 *  an unmapped machine correctly falls through to generic-linux. */
const DMI_DEVICE_CLASSES: Record<string, DeviceClassSlug> = {};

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

export function detectPlatform(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  cpus: { model: string }[],
  primaryDisplay: { size: { width: number; height: number } },
  dmiProductName: string | null = null,
): PlatformInfo {
  const osName = toOS(platform);
  const isSteamDeck = osName === 'linux'
    && cpus.some((c) => DECK_CPU_MODELS.some((m) => c.model.includes(m)));
  const isGameMode = env['XDG_CURRENT_DESKTOP'] === 'gamescope';
  const deviceClass = detectDeviceClass(platform, env, cpus, dmiProductName);
  return { os: osName, isSteamDeck, isGameMode, deviceClass,
    screen: { width: primaryDisplay.size.width, height: primaryDisplay.size.height } };
}

export async function getPlatformInfo(): Promise<PlatformInfo> {
  const { screen } = await import('electron');
  return detectPlatform(process.platform, process.env, os.cpus(), screen.getPrimaryDisplay(), readDmiProductName());
}
