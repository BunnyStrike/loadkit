import { atom } from 'jotai';
import type { InputModality, DisplayMode, PlatformInfo } from '@shared/types';

export function resolveDisplayMode(input: {
  manual: 'auto' | DisplayMode; modality: InputModality; platform: PlatformInfo;
}): DisplayMode {
  const { manual, modality, platform } = input;
  if (manual !== 'auto') return manual;
  if (platform.isGameMode) return 'tv';
  if (platform.isSteamDeck || platform.screen.width <= 900) return 'handheld';
  if (platform.screen.width >= 1600 && modality === 'gamepad') return 'tv';
  return 'desktop';
}

export function applyDomAttrs(doc: Document, modality: InputModality, mode: DisplayMode): void {
  doc.documentElement.setAttribute('data-mode', mode);
  doc.documentElement.setAttribute('data-whatinput', modality);
}

const DEFAULT_PLATFORM: PlatformInfo = { os: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-linux', screen: { width: 1280, height: 800 } };

export const modalityAtom = atom<InputModality>('mouse');
export const manualModeAtom = atom<'auto' | DisplayMode>('auto');
export const platformAtom = atom<PlatformInfo>(DEFAULT_PLATFORM);
export const displayModeAtom = atom((get) => resolveDisplayMode({
  manual: get(manualModeAtom), modality: get(modalityAtom), platform: get(platformAtom),
}));
