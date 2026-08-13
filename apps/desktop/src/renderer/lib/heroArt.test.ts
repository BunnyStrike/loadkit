import { describe, it, expect } from 'vitest';
import type { AppEntry } from '@shared/types';
import { heroArt } from './heroArt';

function makeEntry(art: AppEntry['art']): AppEntry {
  return { id: 'hades', name: 'Hades', url: 'x', category: 'Action', art };
}

describe('heroArt', () => {
  it('uses hero-wide as the backdrop when present', () => {
    const entry = makeEntry({ 'hero-wide': { url: 'https://example.com/hero.jpg' } });
    const result = heroArt(entry);
    expect(result.backdrop).toEqual({ url: 'https://example.com/hero.jpg' });
    expect(result.useBlurCoverFallback).toBe(false);
  });

  it('falls back to the blurred cover when no hero-wide art exists but a cover does', () => {
    const entry = makeEntry({ 'cover-2:3': { url: 'https://example.com/cover.jpg' } });
    const result = heroArt(entry);
    expect(result.backdrop).toBeNull();
    expect(result.useBlurCoverFallback).toBe(true);
  });

  it('falls back to the blurred cover when there is no art at all (most seed entries today)', () => {
    const entry = makeEntry({});
    const result = heroArt(entry);
    expect(result.backdrop).toBeNull();
    expect(result.useBlurCoverFallback).toBe(true);
  });

  it('uses logo-transparent as the logo when present', () => {
    const entry = makeEntry({ 'logo-transparent': { url: 'https://example.com/logo.png' } });
    expect(heroArt(entry).logo).toEqual({ url: 'https://example.com/logo.png' });
  });

  it('has no logo when logo-transparent is absent', () => {
    const entry = makeEntry({ 'hero-wide': { url: 'https://example.com/hero.jpg' } });
    expect(heroArt(entry).logo).toBeNull();
  });

  it('treats a ref-only asset (no url resolved yet) as absent, same as CoverArt/MotionArt do', () => {
    const entry = makeEntry({ 'hero-wide': { ref: 'asset://pending' }, 'logo-transparent': { ref: 'asset://pending-2' } });
    const result = heroArt(entry);
    expect(result.backdrop).toBeNull();
    expect(result.useBlurCoverFallback).toBe(true);
    expect(result.logo).toBeNull();
  });
});
