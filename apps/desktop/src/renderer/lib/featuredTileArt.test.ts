import { describe, it, expect } from 'vitest';
import type { AppEntry } from '@shared/types';
import { featuredTileArt } from './featuredTileArt';

function makeEntry(art: AppEntry['art']): AppEntry {
  return { id: 'hades', name: 'Hades', url: 'x', category: 'Action', art };
}

describe('featuredTileArt', () => {
  it('prefers capsule-wide when present', () => {
    const entry = makeEntry({
      'capsule-wide': { url: 'https://example.com/capsule.jpg' },
      'hero-wide': { url: 'https://example.com/hero.jpg' },
    });
    expect(featuredTileArt(entry)).toEqual({ kind: 'capsule-wide' });
  });

  it('falls back to hero-wide when capsule-wide is absent', () => {
    const entry = makeEntry({ 'hero-wide': { url: 'https://example.com/hero.jpg' } });
    expect(featuredTileArt(entry)).toEqual({ kind: 'hero-wide' });
  });

  it('falls back to the 2:3 cover when neither wide asset is present (most seed entries today)', () => {
    const entry = makeEntry({ 'cover-2:3': { url: 'https://example.com/cover.jpg' } });
    expect(featuredTileArt(entry)).toEqual({ kind: 'cover-2:3' });
  });

  it('falls back to the 2:3 cover when there is no art at all', () => {
    expect(featuredTileArt(makeEntry({}))).toEqual({ kind: 'cover-2:3' });
  });

  it('treats a ref-only wide asset (no url resolved yet) as absent, same as CoverArt/MotionArt/heroArt', () => {
    const entry = makeEntry({
      'capsule-wide': { ref: 'asset://pending' },
      'hero-wide': { ref: 'asset://pending-2' },
      'cover-2:3': { url: 'https://example.com/cover.jpg' },
    });
    expect(featuredTileArt(entry)).toEqual({ kind: 'cover-2:3' });
  });
});
