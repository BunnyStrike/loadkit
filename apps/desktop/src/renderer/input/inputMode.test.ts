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
  // detectDeviceClass returns 'generic-desktop' for exactly and only macOS and Windows (its
  // first branch is `platform !== 'linux'`). A 4K monitor on a desktop OS with a mouse is a
  // monitor a metre from your face, not a couch panel -- Game Mode does not exist there.
  // Observed on a Mac before this gate: Settings' System panel read os macos / Steam Deck
  // false / Game Mode false / input mouse / resolved mode TV, i.e. the whole app at couch
  // density with 268px tiles in a plain desktop window.
  it('does not promote a desktop OS to tv on a large monitor', () => {
    expect(resolveDisplayMode({
      manual: 'auto', modality: 'mouse',
      platform: { ...base, os: 'macos', nodePlatform: 'darwin', deviceClass: 'generic-desktop', screen: { width: 3840, height: 2160 } },
    })).toBe('desktop');
  });

  // ...but a desktop OS being driven by a gamepad on a big panel is still a couch session.
  it('still promotes a desktop OS to tv once a gamepad is driving it', () => {
    expect(resolveDisplayMode({
      manual: 'auto', modality: 'gamepad',
      platform: { ...base, os: 'macos', nodePlatform: 'darwin', deviceClass: 'generic-desktop', screen: { width: 3840, height: 2160 } },
    })).toBe('tv');
  });

  it('4K panel (2560+) resolves to tv even with mouse modality — the bug fix', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'mouse', platform: { ...base, screen: { width: 3840, height: 2160 } } })).toBe('tv');
  });
  it('1080p desktop monitor with mouse stays desktop (not swept into the tv branch)', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'mouse', platform: base })).toBe('desktop');
  });
  it('1080p desktop monitor with gamepad resolves to tv', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'gamepad', platform: base })).toBe('tv');
  });
  it('narrow 800px screen resolves to handheld', () => {
    expect(resolveDisplayMode({ manual: 'auto', modality: 'mouse', platform: { ...base, screen: { width: 800, height: 1280 } } })).toBe('handheld');
  });
  it('manual override wins even on a 4K panel', () => {
    expect(resolveDisplayMode({ manual: 'desktop', modality: 'mouse', platform: { ...base, screen: { width: 3840, height: 2160 } } })).toBe('desktop');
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
