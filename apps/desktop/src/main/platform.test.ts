import { describe, it, expect } from 'vitest';
import { detectPlatform } from './platform';

const display = { size: { width: 1280, height: 800 } } as any;

describe('detectPlatform', () => {
  it('flags Steam Deck from CPU model', () => {
    const info = detectPlatform('linux', { XDG_CURRENT_DESKTOP: 'KDE' },
      [{ model: 'AMD Custom APU 0405' }] as any, display);
    expect(info.os).toBe('linux');
    expect(info.isSteamDeck).toBe(true);
    expect(info.isGameMode).toBe(false);
  });
  it('flags Game Mode from gamescope session', () => {
    const info = detectPlatform('linux', { XDG_CURRENT_DESKTOP: 'gamescope' },
      [{ model: 'AMD Custom APU 0405' }] as any, display);
    expect(info.isGameMode).toBe(true);
  });
  it('maps darwin to macos and never flags Deck', () => {
    const info = detectPlatform('darwin', {}, [{ model: 'Apple M2' }] as any, display);
    expect(info.os).toBe('macos');
    expect(info.isSteamDeck).toBe(false);
  });
});
