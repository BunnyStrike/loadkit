import { describe, it, expect } from 'vitest';
import { computeInputDiagnostics } from './App';
import type { PlatformInfo } from '@shared/types';

// Steam Machine device class — expects a controller (see noControllerHint.ts's
// CONTROLLER_ONLY_DEVICE_CLASSES), so hintKind should be computed, not null.
const steamMachine: PlatformInfo = {
  os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
  deviceClass: 'steam-machine', screen: { width: 3840, height: 2160 },
};
// Plain desktop — keyboard/mouse is the expected setup, so the hint (and therefore hintKind)
// never applies here.
const desktop: PlatformInfo = {
  os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
  deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
};

const pad = { index: 0, id: 'Microsoft X-Box 360 pad 0', connected: true };

describe('computeInputDiagnostics', () => {
  it('is "unfocused" when the document lacks focus, even with a pad visible', () => {
    const result = computeInputDiagnostics({
      platform: steamMachine, hasFocus: false, gamepads: [pad], modality: 'gamepad',
    });
    expect(result.hasFocus).toBe(false);
    expect(result.padCount).toBe(1);
    expect(result.hintKind).toBe('unfocused');
  });

  it('is "noPad" when focused with no gamepad visible', () => {
    const result = computeInputDiagnostics({
      platform: steamMachine, hasFocus: true, gamepads: [], modality: 'keyboard',
    });
    expect(result.hasFocus).toBe(true);
    expect(result.padCount).toBe(0);
    expect(result.hintKind).toBe('noPad');
  });

  it('is "silentPad" when focused with a gamepad visible but not (yet) the input source', () => {
    const result = computeInputDiagnostics({
      platform: steamMachine, hasFocus: true, gamepads: [pad], modality: 'mouse',
    });
    expect(result.hasFocus).toBe(true);
    expect(result.padCount).toBe(1);
    expect(result.hintKind).toBe('silentPad');
  });

  it('healthy case: is null on a device class that does not expect a controller', () => {
    const result = computeInputDiagnostics({
      platform: desktop, hasFocus: true, gamepads: [pad], modality: 'gamepad',
    });
    expect(result.hasFocus).toBe(true);
    expect(result.padCount).toBe(1);
    expect(result.hintKind).toBeNull();
  });

  it('carries padCount as the gamepads array length even if trimmed down separately', () => {
    const result = computeInputDiagnostics({
      platform: steamMachine, hasFocus: true, gamepads: [pad, { ...pad, index: 1 }], modality: 'gamepad',
    });
    expect(result.padCount).toBe(2);
    expect(result.gamepads).toHaveLength(2);
  });

  describe('readerStats -> desktopLayout', () => {
    const gameMode: PlatformInfo = {
      os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: true,
      deviceClass: 'generic-linux', screen: { width: 1920, height: 1080 },
    };

    it('defaults readerStats to "nothing open" when omitted — never selects desktopLayout', () => {
      const result = computeInputDiagnostics({
        platform: gameMode, hasFocus: true, gamepads: [], modality: 'keyboard',
      });
      expect(result.hintKind).toBe('noPad');
    });

    it('is "desktopLayout" when the reader has devices open, has emitted no intents, under Game Mode, AND non-gamepad input has been observed since launch', () => {
      const result = computeInputDiagnostics({
        platform: gameMode, hasFocus: true, gamepads: [], modality: 'keyboard',
        readerStats: { devices: 1, intentsEmitted: 0 },
        sawNonGamepadInputSinceLaunch: true,
      });
      expect(result.hintKind).toBe('desktopLayout');
    });

    // Regression test for the reviewer's "fresh-launch misfire" finding: a healthy, untouched
    // session ALSO has devices open + zero intents (Steam's evdev nodes open within a second of
    // any Game Mode launch, and nothing has been pressed yet) — without
    // `sawNonGamepadInputSinceLaunch` defaulting to false, every fresh launch would misreport
    // desktopLayout.
    it('healthy launch, untouched — reader signature present but sawNonGamepadInputSinceLaunch omitted (defaults false) — stays "noPad"', () => {
      const result = computeInputDiagnostics({
        platform: gameMode, hasFocus: true, gamepads: [], modality: 'keyboard',
        readerStats: { devices: 1, intentsEmitted: 0 },
      });
      expect(result.hintKind).toBe('noPad');
    });

    it('healthy launch, untouched — reader signature present, sawNonGamepadInputSinceLaunch explicitly false — stays "noPad"', () => {
      const result = computeInputDiagnostics({
        platform: gameMode, hasFocus: true, gamepads: [], modality: 'keyboard',
        readerStats: { devices: 1, intentsEmitted: 0 },
        sawNonGamepadInputSinceLaunch: false,
      });
      expect(result.hintKind).toBe('noPad');
    });

    it('is never "desktopLayout" once intents have actually been emitted, even with non-gamepad input observed', () => {
      const result = computeInputDiagnostics({
        platform: gameMode, hasFocus: true, gamepads: [], modality: 'keyboard',
        readerStats: { devices: 1, intentsEmitted: 3 },
        sawNonGamepadInputSinceLaunch: true,
      });
      expect(result.hintKind).toBe('noPad');
    });
  });

  it('is null once any controller input has driven the UI — the banner is gone, so there is nothing to classify', () => {
    // 0.1.19 on a Steam Machine: Chromium never sees the pad in Game Mode (gamepads: []), yet
    // 50 evdev intents had navigated the UI and the banner was correctly hidden — while this
    // function still reported `noPad`. everInputSeen is the banner's own gate.
    const result = computeInputDiagnostics({
      platform: steamMachine, hasFocus: true, gamepads: [], modality: 'gamepad',
      readerStats: { devices: 2, intentsEmitted: 50 }, everInputSeen: true,
    });
    expect(result.hintKind).toBeNull();
    expect(result.everInputSeen).toBe(true);
  });

  it('defaults everInputSeen to false and still classifies when nothing has been pressed', () => {
    const result = computeInputDiagnostics({
      platform: steamMachine, hasFocus: true, gamepads: [], modality: 'gamepad',
      readerStats: { devices: 2, intentsEmitted: 0 },
    });
    expect(result.everInputSeen).toBe(false);
    expect(result.hintKind).toBe('noPad');
  });
});
