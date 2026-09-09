import { describe, it, expect } from 'vitest';
import { resolveDisplayMode, applyDomAttrs, pointerIsDriving } from './inputMode';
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

  it('writes data-pointer from what the caller decided', () => {
    const doc = document.implementation.createHTMLDocument();
    applyDomAttrs(doc, 'mouse', 'desktop', true);
    expect(doc.documentElement.getAttribute('data-pointer')).toBe('active');
    applyDomAttrs(doc, 'mouse', 'desktop', false);
    expect(doc.documentElement.getAttribute('data-pointer')).toBe('idle');
  });

  it('defaults to idle when the caller does not say — never hide a selector by omission', () => {
    const doc = document.implementation.createHTMLDocument();
    applyDomAttrs(doc, 'mouse', 'desktop');
    expect(doc.documentElement.getAttribute('data-pointer')).toBe('idle');
  });
});

describe('pointerIsDriving', () => {
  const desktop = { expectsController: false };
  const couch = { expectsController: true };

  // The whole point: on a Mac or PC the ring must be off from the FIRST FRAME, not once the
  // user happens to twitch the mouse. Otherwise a big glowing selector sits on a random tile
  // on every screen until then — the report this was written for.
  it('treats the pointer as driving on a desktop before any input at all', () => {
    expect(pointerIsDriving({ modality: 'mouse', sawNonGamepadInput: false, ...desktop })).toBe(true);
  });

  // ...and the exact opposite on a couch unit, where the ring IS the affordance. modality
  // reads 'mouse' here only because that is the atom's startup placeholder.
  it('does NOT treat the pointer as driving on an untouched couch session', () => {
    expect(pointerIsDriving({ modality: 'mouse', sawNonGamepadInput: false, ...couch })).toBe(false);
  });

  // Steam feeding the desktop layout: a real mouse event on a couch unit means the mouse
  // genuinely is the working input, so the pointer treatment is right after all.
  it('lets a real observed pointer event override the couch default', () => {
    expect(pointerIsDriving({ modality: 'mouse', sawNonGamepadInput: true, ...couch })).toBe(true);
  });

  it('never treats the pointer as driving while a gamepad is', () => {
    expect(pointerIsDriving({ modality: 'gamepad', sawNonGamepadInput: true, ...desktop })).toBe(false);
    expect(pointerIsDriving({ modality: 'gamepad', sawNonGamepadInput: false, ...couch })).toBe(false);
  });

  it('never treats the pointer as driving while a keyboard is', () => {
    expect(pointerIsDriving({ modality: 'keyboard', sawNonGamepadInput: true, ...desktop })).toBe(false);
  });
});
