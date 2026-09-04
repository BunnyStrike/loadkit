import { describe, it, expect } from 'vitest';
import { uiScale } from './uiScale';

describe('uiScale', () => {
  it('tv at 1080p reference is 1.0', () => {
    expect(uiScale(1920, 1080, 'tv')).toBeCloseTo(1.0, 2);
  });
  it('tv at 4K (2160 tall) scales up ~2x', () => {
    expect(uiScale(3840, 2160, 'tv')).toBeCloseTo(2.0, 1);
  });
  it('tv clamps to a ceiling (never absurd)', () => {
    expect(uiScale(7680, 4320, 'tv')).toBeLessThanOrEqual(2.5);
  });
  it('tv clamps to a floor of 1.0 on a small tv viewport', () => {
    expect(uiScale(1280, 720, 'tv')).toBe(1.0);
  });
  it('handheld is always 1.0 (tokens already sized for the Deck)', () => {
    expect(uiScale(1280, 800, 'handheld')).toBe(1.0);
  });
  it('desktop stays ~1.0 at 1080p and only mildly scales large monitors', () => {
    expect(uiScale(1920, 1080, 'desktop')).toBe(1.0);
    expect(uiScale(3840, 2160, 'desktop')).toBeLessThanOrEqual(1.2);
  });

  // PINNED ON PURPOSE. The 2026-09-03 scaling repair changed the MECHANISM (zoom -> scaled
  // density tokens) and must not change effective density. If this test needs updating, that
  // is a density decision and belongs in its own change with its own hardware check — see
  // docs/superpowers/specs/2026-09-03-loadkit-tv-scaling-repair-design.md.
  it('tv at 4K stays exactly 2.0 across the zoom -> token-scaling rewrite', () => {
    expect(uiScale(3840, 2160, 'tv')).toBe(2.0);
  });
});
