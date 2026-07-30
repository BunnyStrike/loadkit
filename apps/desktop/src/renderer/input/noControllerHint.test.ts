import { describe, it, expect } from 'vitest';
import { expectsController, shouldShowNoControllerHint } from './noControllerHint';
import type { PlatformInfo } from '@shared/types';

const desktop: PlatformInfo = { os: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } };
const gameMode: PlatformInfo = { os: 'linux', isSteamDeck: false, isGameMode: true, deviceClass: 'generic-linux', screen: { width: 1920, height: 1080 } };
const steamMachine: PlatformInfo = { os: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'steam-machine', screen: { width: 3840, height: 2160 } };
const deckLcd: PlatformInfo = { os: 'linux', isSteamDeck: true, isGameMode: false, deviceClass: 'steamdeck-lcd', screen: { width: 1280, height: 800 } };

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
