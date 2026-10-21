import { describe, expect, it } from 'vitest';
import { hintsFor } from './hintBar';

describe('hintsFor', () => {
  it('always offers Select, Back and Start for Settings', () => {
    for (const route of ['library', 'games', 'apps', 'guides', 'settings', 'downloads', 'game-details', 'recipe']) {
      expect(hintsFor(route)).toMatchObject({ confirm: 'Select', back: 'Back', start: 'Settings' });
    }
  });
  it('shows Y Search only on the searchable routes', () => {
    expect(hintsFor('library').north).toBe('Search');
    expect(hintsFor('games').north).toBe('Search');
    expect(hintsFor('apps').north).toBe('Search');
    for (const route of ['guides', 'settings', 'downloads', 'account', 'game-details', 'detail', 'recipe']) expect(hintsFor(route).north).toBeUndefined();
  });
  it('shows X Game options only on Games', () => {
    expect(hintsFor('games').altAction).toBe('Game options');
    for (const route of ['library', 'apps', 'game-details']) expect(hintsFor(route).altAction).toBeUndefined();
  });
  it('pre-launch: X Play without, Y Details', () => {
    expect(hintsFor('pre-launch')).toMatchObject({ confirm: 'Select', back: 'Back', altAction: 'Play without', north: 'Details' });
  });
});
