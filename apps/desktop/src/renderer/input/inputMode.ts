import { atom } from 'jotai';
import type { InputModality, DisplayMode, PlatformInfo } from '@shared/types';

export function resolveDisplayMode(input: {
  manual: 'auto' | DisplayMode; modality: InputModality; platform: PlatformInfo;
}): DisplayMode {
  const { manual, modality, platform } = input;
  if (manual !== 'auto') return manual;
  if (platform.isGameMode) return 'tv';
  if (platform.isSteamDeck || platform.screen.width <= 900) return 'handheld';
  // A very large panel (4K-class) is a couch TV regardless of current modality —
  // don't leave it stuck tiny in desktop mode before the pad emits.
  if (platform.screen.width >= 2560) return 'tv';
  // A large-but-not-huge display is a TV only once a gamepad is actually in use.
  if (platform.screen.width >= 1600 && modality === 'gamepad') return 'tv';
  return 'desktop';
}

export function applyDomAttrs(doc: Document, modality: InputModality, mode: DisplayMode): void {
  doc.documentElement.setAttribute('data-mode', mode);
  doc.documentElement.setAttribute('data-whatinput', modality);
}

// Placeholder until the main process answers `getPlatformInfo` (one IPC round-trip at startup,
// App.tsx). `nodePlatform` is part of that placeholder and is therefore a GUESS for the first
// tick on a Mac or PC — acceptable because the only screen that reads it (Detail) is reached by
// navigating, long after the atom is filled in, and because the alternative (an optional field)
// would let a genuinely-unknown platform be mistaken for Linux in code that never checks.
const DEFAULT_PLATFORM: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-linux', screen: { width: 1280, height: 800 } };

export const modalityAtom = atom<InputModality>('mouse');
export const manualModeAtom = atom<'auto' | DisplayMode>('auto');
export const platformAtom = atom<PlatformInfo>(DEFAULT_PLATFORM);
/** Sticky: true once a REAL (isTrusted) mouse/keyboard event has fired since launch — set by
 *  useInput.ts's mousemove/mousedown/wheel/keydown listeners, the same events that drive
 *  `modalityAtom`. Distinct from `modalityAtom` on purpose: that atom's initial value is
 *  `'mouse'` as a startup placeholder (see DEFAULT_PLATFORM above for the parallel case), so a
 *  session where nothing has been touched yet would already read `modality === 'mouse'` and
 *  falsely look identical to one where the pad genuinely acts as a mouse. This atom starts
 *  `false` and only ever flips true from an observed event, so it can safely gate
 *  `noControllerHint.ts`'s `desktopLayout` diagnosis (see the reader-devices-open-but-silent
 *  discriminator there) without misfiring on a healthy, merely-untouched launch. */
export const sawNonGamepadInputAtom = atom<boolean>(false);
export const displayModeAtom = atom((get) => resolveDisplayMode({
  manual: get(manualModeAtom), modality: get(modalityAtom), platform: get(platformAtom),
}));
