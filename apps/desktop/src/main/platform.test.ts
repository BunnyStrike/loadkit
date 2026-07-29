import { describe, it, expect } from 'vitest';
import { detectPlatform, detectDeviceClass } from './platform';

const display = { size: { width: 1280, height: 800 } } as any;

describe('detectPlatform', () => {
  it('flags Steam Deck from CPU model', () => {
    const info = detectPlatform('linux', { XDG_CURRENT_DESKTOP: 'KDE' },
      [{ model: 'AMD Custom APU 0405' }] as any, display, null);
    expect(info.os).toBe('linux');
    expect(info.isSteamDeck).toBe(true);
    expect(info.isGameMode).toBe(false);
  });
  it('flags Game Mode from gamescope session', () => {
    const info = detectPlatform('linux', { XDG_CURRENT_DESKTOP: 'gamescope' },
      [{ model: 'AMD Custom APU 0405' }] as any, display, null);
    expect(info.isGameMode).toBe(true);
  });
  it('maps darwin to macos and never flags Deck', () => {
    const info = detectPlatform('darwin', {}, [{ model: 'Apple M2' }] as any, display, null);
    expect(info.os).toBe('macos');
    expect(info.isSteamDeck).toBe(false);
  });
});

describe('detectDeviceClass', () => {
  const cpu = (model: string) => [{ model }];

  it('identifies an LCD Steam Deck by its APU', () => {
    expect(detectDeviceClass('linux', {}, cpu('AMD Custom APU 0405'), null)).toBe('steamdeck-lcd');
  });

  it('identifies an OLED Steam Deck by its APU', () => {
    expect(detectDeviceClass('linux', {}, cpu('AMD Custom APU 0932'), null)).toBe('steamdeck-oled');
  });

  it('falls back to generic-linux on unknown Linux hardware', () => {
    expect(detectDeviceClass('linux', {}, cpu('AMD Ryzen 7 7840U'), 'Some Mini PC')).toBe('generic-linux');
  });

  it('reports bazzite-desktop when the OS identifies as Bazzite', () => {
    expect(detectDeviceClass('linux', { LOADKIT_OS_ID: 'bazzite' }, cpu('AMD Ryzen 5'), null))
      .toBe('bazzite-desktop');
  });

  it('reports generic-desktop on macOS and Windows', () => {
    expect(detectDeviceClass('darwin', {}, cpu('Apple M3'), null)).toBe('generic-desktop');
    expect(detectDeviceClass('win32', {}, cpu('Intel i7'), null)).toBe('generic-desktop');
  });

  it('falls through to DMI lookup for non-Deck AMD CPUs (Steam Machine)', () => {
    expect(detectDeviceClass('linux', {}, cpu('AMD Custom CPU 1772'), 'Fremont')).toBe('steam-machine');
  });
});
