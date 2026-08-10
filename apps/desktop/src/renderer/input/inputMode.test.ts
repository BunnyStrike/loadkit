import { describe, it, expect } from 'vitest';
import { resolveDisplayMode, applyDomAttrs } from './inputMode';
import type { PlatformInfo } from '@shared/types';

const base: PlatformInfo = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-linux', screen: { width: 1920, height: 1080 } };

describe('resolveDisplayMode', () => {
  it('honors a manual override above everything', () => {
    expect(resolveDisplayMode({ manual: 'desktop', modality: 'gamepad', platform: { ...base, isGameMode: true } })).toBe('desktop');
  });
  it('Game Mode resolves to tv', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'gamepad', platform: { ...base, isGameMode: true } })).toBe('tv');
  });
  it('Steam Deck (desktop mode) resolves to handheld', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'gamepad', platform: { ...base, isSteamDeck: true } })).toBe('handheld');
  });
  it('big screen + gamepad resolves to tv', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'gamepad', platform: base })).toBe('tv');
  });
  it('default desktop for mouse on a normal monitor', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'mouse', platform: { ...base, screen: { width: 1440, height: 900 } } })).toBe('desktop');
  });
});

describe('applyDomAttrs', () => {
  it('writes data-mode and data-whatinput on the root element', () => {
    const doc = document.implementation.createHTMLDocument();
    applyDomAttrs(doc, 'gamepad', 'tv');
    expect(doc.documentElement.getAttribute('data-mode')).toBe('tv');
    expect(doc.documentElement.getAttribute('data-whatinput')).toBe('gamepad');
  });
});
