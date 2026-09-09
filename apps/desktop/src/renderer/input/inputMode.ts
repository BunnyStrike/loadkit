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
  //
  // ...but only on a device that could BE a couch. `detectDeviceClass` returns 'generic-desktop'
  // for exactly and only macOS and Windows (its first branch is `platform !== 'linux'`), where
  // Game Mode does not exist and a 3840px display is a monitor a metre from your face. Observed
  // on a Mac before this gate: os macos / Steam Deck false / Game Mode false / input mouse /
  // resolved mode `tv` — the whole app at couch density, 268px tiles and 22px base type, in a
  // plain desktop window. A pad-driven desktop OS still reaches `tv` via the rule below.
  //
  // This REFINES the 2026-08-13 decision (plans/2026-08-13-loadkit-tv-scaling-and-hero.md
  // step 5) rather than reversing it: that rule's purpose was that a 4K TV must not be stuck in
  // desktop mode before the pad emits, which is a couch-Linux scenario. Its guarding test below
  // builds on a `generic-linux` fixture and is untouched by this gate — every SteamOS / Deck /
  // Steam Machine / Bazzite / generic-Linux path resolves exactly as before.
  if (platform.deviceClass !== 'generic-desktop' && platform.screen.width >= 2560) return 'tv';
  // A large-but-not-huge display is a TV only once a gamepad is actually in use.
  if (platform.screen.width >= 1600 && modality === 'gamepad') return 'tv';
  return 'desktop';
}

/**
 * Whether the POINTER should be treated as the thing driving the UI — which is what decides
 * whether the spatial-navigation focus ring is drawn (see `applyDomAttrs` and tokens.css).
 *
 * Not simply `modality === 'mouse'`. `modalityAtom` starts at the placeholder `'mouse'`, so
 * that alone would hide the selector on an untouched couch session — the "selector vanished
 * until I hovered something" bug this app has fixed five separate times. So the DEFAULT comes
 * from the device, and real observed input overrides it:
 *
 *   - On a couch/handheld unit (Game Mode, Steam Deck, Steam Machine — `expectsController`),
 *     the ring is the primary affordance and shows from the first frame. Only a REAL observed
 *     mouse/keyboard event (`sawNonGamepadInput`) hides it, which is the case where Steam is
 *     feeding the desktop layout and the mouse genuinely is the working input.
 *   - Anywhere else — a Mac, a PC, a desktop Linux box outside Game Mode — a mouse is the
 *     expected input, so the ring stays off until something else actually drives. Waiting for a
 *     mousemove instead would put a big glowing selector on a random tile on every screen for
 *     as long as the user had not yet twitched the mouse.
 *
 * Picking up a controller flips `modality` to `'gamepad'` and the ring returns immediately,
 * on any device.
 */
export function pointerIsDriving(input: {
  modality: InputModality; sawNonGamepadInput: boolean; expectsController: boolean;
}): boolean {
  if (input.modality !== 'mouse') return false;
  return input.sawNonGamepadInput || !input.expectsController;
}

/**
 * Stamps the three attributes CSS reads off `<html>`.
 *
 * `data-pointer` gates the spatial-navigation focus ring (tokens.css); pass
 * `pointerIsDriving(...)` above, which is where that decision and its reasoning live.
 *
 * It defaults to `false` so a caller that forgets it SHOWS the ring rather than hides it. The
 * costs are asymmetric: a ring visible during mouse use is slightly ugly; a missing ring on a
 * controller is an app you cannot navigate at all.
 */
export function applyDomAttrs(
  doc: Document, modality: InputModality, mode: DisplayMode, pointerActive = false,
): void {
  doc.documentElement.setAttribute('data-mode', mode);
  doc.documentElement.setAttribute('data-whatinput', modality);
  doc.documentElement.setAttribute('data-pointer', pointerActive ? 'active' : 'idle');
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
