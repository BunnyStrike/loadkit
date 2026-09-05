import { describe, it, expect } from 'vitest';
import { expectsController, selectHintMessageKind, shouldShowNoControllerHint } from './noControllerHint';
import type { PlatformInfo } from '@shared/types';

const desktop: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } };
const gameMode: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: true, deviceClass: 'generic-linux', screen: { width: 1920, height: 1080 } };
const steamMachine: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'steam-machine', screen: { width: 3840, height: 2160 } };
const deckLcd: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: true, isGameMode: false, deviceClass: 'steamdeck-lcd', screen: { width: 1280, height: 800 } };

describe('expectsController', () => {
  it('is true under Steam Game Mode regardless of device class', () => {
    expect(expectsController(gameMode)).toBe(true);
  });
  it('is true for a steam-machine device class even outside Game Mode', () => {
    expect(expectsController(steamMachine)).toBe(true);
  });
  it('is true for a steamdeck-lcd device class', () => {
    expect(expectsController(deckLcd)).toBe(true);
  });
  it('is false for a plain desktop', () => {
    expect(expectsController(desktop)).toBe(false);
  });
  it('is false for generic-linux outside Game Mode', () => {
    expect(expectsController({ ...desktop, deviceClass: 'generic-linux' })).toBe(false);
  });
});

describe('shouldShowNoControllerHint', () => {
  it('shows once game mode + no input ever seen + past grace', () => {
    expect(shouldShowNoControllerHint({ platform: gameMode, everInputSeen: false, pastGrace: true })).toBe(true);
  });
  it('does not show once real input has been seen', () => {
    expect(shouldShowNoControllerHint({ platform: gameMode, everInputSeen: true, pastGrace: true })).toBe(false);
  });
  it('does not show on a plain desktop', () => {
    expect(shouldShowNoControllerHint({ platform: desktop, everInputSeen: false, pastGrace: true })).toBe(false);
  });
  it('does not show before the grace period elapses', () => {
    expect(shouldShowNoControllerHint({ platform: gameMode, everInputSeen: false, pastGrace: false })).toBe(false);
  });
});

// Baseline reader stats that never trigger 'desktopLayout' on their own — either field alone
// zeroes out the condition (`readerDevicesOpen > 0 && readerIntentsEmitted === 0`).
const noReaderSignal = { readerDevicesOpen: 0, readerIntentsEmitted: 0 };
// A reader that HAS satisfied the desktopLayout signature: devices open, nothing ever emitted.
const desktopLayoutSignal = { readerDevicesOpen: 1, readerIntentsEmitted: 0 };
// Most tests below don't care about the fourth discriminator (the reader signal alone already
// decides the outcome, e.g. noReaderSignal or an unfocused/connected short-circuit) — default it
// to `false` so those tests stay about what they're actually testing, and override explicitly in
// the `desktopLayout` describe block below, where it's the entire point.
const noNonGamepadInput = { sawNonGamepadInputSinceLaunch: false as const };

describe('selectHintMessageKind', () => {
  it('is "unfocused" whenever the document is not focused, even with a pad connected', () => {
    expect(selectHintMessageKind({ docFocused: false, connected: false, isGameMode: true, ...noReaderSignal, ...noNonGamepadInput })).toBe('unfocused');
    expect(selectHintMessageKind({ docFocused: false, connected: true, isGameMode: true, ...noReaderSignal, ...noNonGamepadInput })).toBe('unfocused');
  });
  it('is "unfocused" even when the desktopLayout signature is also present — focus is checked first', () => {
    expect(selectHintMessageKind({ docFocused: false, connected: false, isGameMode: true, ...desktopLayoutSignal, sawNonGamepadInputSinceLaunch: true })).toBe('unfocused');
  });
  it('is "noPad" when focused with no gamepad visible and no reader signal', () => {
    expect(selectHintMessageKind({ docFocused: true, connected: false, isGameMode: true, ...noReaderSignal, ...noNonGamepadInput })).toBe('noPad');
  });
  it('is "noPad" (not desktopLayout) outside Game Mode, even with the reader signal present and non-gamepad input observed', () => {
    expect(selectHintMessageKind({ docFocused: true, connected: false, isGameMode: false, ...desktopLayoutSignal, sawNonGamepadInputSinceLaunch: true })).toBe('noPad');
  });
  it('is "silentPad" when focused with a gamepad visible', () => {
    expect(selectHintMessageKind({ docFocused: true, connected: true, isGameMode: true, ...noReaderSignal, ...noNonGamepadInput })).toBe('silentPad');
  });
  it('is "silentPad" (not desktopLayout) when a pad IS connected, even with the reader signal present and non-gamepad input observed — desktopLayout only supersedes noPad', () => {
    expect(selectHintMessageKind({ docFocused: true, connected: true, isGameMode: true, ...desktopLayoutSignal, sawNonGamepadInputSinceLaunch: true })).toBe('silentPad');
  });

  describe('desktopLayout — Steam feeding the desktop layout instead of the gamepad', () => {
    it('is selected when Game Mode + focused + reader has devices open, zero intents emitted, AND non-gamepad input has been observed', () => {
      expect(selectHintMessageKind({ docFocused: true, connected: false, isGameMode: true, ...desktopLayoutSignal, sawNonGamepadInputSinceLaunch: true })).toBe('desktopLayout');
    });
    it('takes precedence over noPad: same inputs that would otherwise be noPad become desktopLayout', () => {
      const withoutReaderSignal = selectHintMessageKind({ docFocused: true, connected: false, isGameMode: true, ...noReaderSignal, sawNonGamepadInputSinceLaunch: true });
      const withReaderSignal = selectHintMessageKind({ docFocused: true, connected: false, isGameMode: true, ...desktopLayoutSignal, sawNonGamepadInputSinceLaunch: true });
      expect(withoutReaderSignal).toBe('noPad');
      expect(withReaderSignal).toBe('desktopLayout');
    });
    it('is NOT selected when eventsRead/intents have actually been emitted (readerIntentsEmitted > 0), even with non-gamepad input observed', () => {
      expect(selectHintMessageKind({
        docFocused: true, connected: false, isGameMode: true, readerDevicesOpen: 1, readerIntentsEmitted: 3,
        sawNonGamepadInputSinceLaunch: true,
      })).toBe('noPad');
    });
    it('is NOT selected when no reader devices are open at all', () => {
      expect(selectHintMessageKind({
        docFocused: true, connected: false, isGameMode: true, readerDevicesOpen: 0, readerIntentsEmitted: 0,
        sawNonGamepadInputSinceLaunch: true,
      })).toBe('noPad');
    });

    // The fix for the reviewer's "fresh-launch misfire" finding: readerDevicesOpen>0 &&
    // intentsEmitted===0 is ALSO exactly what a healthy, untouched session looks like (the
    // evdev nodes open within a second of any Game Mode launch, and nothing has been pressed
    // yet). Without requiring `sawNonGamepadInputSinceLaunch`, that healthy session would
    // wrongly get told to flip a Steam setting that was never broken.
    it('healthy launch, untouched — devices open, zero intents, but NO non-gamepad input observed — falls through to noPad, not desktopLayout', () => {
      expect(selectHintMessageKind({
        docFocused: true, connected: false, isGameMode: true, ...desktopLayoutSignal,
        sawNonGamepadInputSinceLaunch: false,
      })).toBe('noPad');
    });
    it('is selected once the renderer has observed non-gamepad input (e.g. a keydown), reader signal otherwise unchanged', () => {
      expect(selectHintMessageKind({
        docFocused: true, connected: false, isGameMode: true, ...desktopLayoutSignal,
        sawNonGamepadInputSinceLaunch: true,
      })).toBe('desktopLayout');
    });
  });
});
