import { describe, expect, it } from 'vitest';
import { readLibraryCache, type CacheDeps } from './librarycache';

/** Both layouts, exactly as measured on disk 2026-08-02. */
function deps(files: Record<string, string[]>, mtimes: Record<string, number> = {}): CacheDeps {
  return {
    walk: (dir: string) => files[dir] ?? [],
    mtime: (p: string) => mtimes[p] ?? 0,
  };
}

describe('readLibraryCache', () => {
  it('reads the FLAT layout (older apps)', () => {
    const art = readLibraryCache('/cache', '620', deps({
      '/cache/620': [
        '/cache/620/header.jpg',
        '/cache/620/library_600x900.jpg',
        '/cache/620/library_hero.jpg',
        '/cache/620/library_hero_blur.jpg',
        '/cache/620/logo.png',
        '/cache/620/25a5a16b.jpg',
      ],
    }));
    expect(art['cover-2:3']).toBe('/cache/620/library_600x900.jpg');
    expect(art['capsule-wide']).toBe('/cache/620/header.jpg');
    expect(art['hero-wide']).toBe('/cache/620/library_hero.jpg');
    expect(art['logo-transparent']).toBe('/cache/620/logo.png');
  });

  it('reads the NESTED sha1 layout with the newer filenames', () => {
    const art = readLibraryCache('/cache', '1091500', deps({
      '/cache/1091500': [
        '/cache/1091500/6399de67/library_capsule.jpg',
        '/cache/1091500/812a216d/library_header.jpg',
        '/cache/1091500/cf8cec80/library_hero.jpg',
        '/cache/1091500/37680a27/logo.png',
        '/cache/1091500/6897c384.jpg',
      ],
    }));
    expect(art['cover-2:3']).toBe('/cache/1091500/6399de67/library_capsule.jpg');
    expect(art['capsule-wide']).toBe('/cache/1091500/812a216d/library_header.jpg');
    expect(art['hero-wide']).toBe('/cache/1091500/cf8cec80/library_hero.jpg');
    expect(art['logo-transparent']).toBe('/cache/1091500/37680a27/logo.png');
  });

  it('treats the root <sha1>.jpg as the icon, and only at the root', () => {
    const art = readLibraryCache('/cache', '10', deps({
      '/cache/10': ['/cache/10/6b0312cd.jpg', '/cache/10/deep/other.jpg'],
    }));
    expect(art.icon).toBe('/cache/10/6b0312cd.jpg');
  });

  it('does NOT pick up <sha1>.jpg from nested folders — only the root level', () => {
    const art = readLibraryCache('/cache', '11', deps({
      '/cache/11': ['/cache/11/6399de67/6399de67.jpg'],
    }));
    expect(art.icon).toBeUndefined();
  });

  it('IGNORES library_hero_blur.jpg — it is 192x62 and useless', () => {
    const art = readLibraryCache('/cache', '7', deps({
      '/cache/7': ['/cache/7/library_hero_blur.jpg'],
    }));
    expect(art['hero-wide']).toBeUndefined();
  });

  it('prefers the newer file when both filename generations are present', () => {
    const art = readLibraryCache('/cache', '9', deps(
      { '/cache/9': ['/cache/9/header.jpg', '/cache/9/x/library_header.jpg'] },
      { '/cache/9/header.jpg': 100, '/cache/9/x/library_header.jpg': 200 },
    ));
    expect(art['capsule-wide']).toBe('/cache/9/x/library_header.jpg');
  });

  it('returns an empty map for an app with no cached art', () => {
    expect(readLibraryCache('/cache', '404', deps({}))).toEqual({});
  });
});
