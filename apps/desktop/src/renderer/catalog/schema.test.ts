import { describe, it, expect } from 'vitest';
import { parseCatalog } from './schema';

describe('parseCatalog', () => {
  it('accepts a valid entry array', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://netflix.com',
      art: { 'cover-2:3': { url: 'covers/a.png' } }, category: 'Entertainment' }];
    expect(parseCatalog(raw)).toHaveLength(1);
    expect(parseCatalog(raw)[0].name).toBe('Netflix');
  });
  it('drops malformed entries but keeps valid ones', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://x', category: 'E' },
      { id: 'b' /* missing fields */ }];
    expect(parseCatalog(raw)).toHaveLength(1);
  });
  it('returns [] for non-array input', () => {
    expect(parseCatalog(null)).toEqual([]);
    expect(parseCatalog({})).toEqual([]);
  });
  it('defaults art to {} when the entry has none, and accepts multiple asset kinds', () => {
    const bare = parseCatalog([{ id: 'a', name: 'Netflix', url: 'https://x', category: 'E' }]);
    expect(bare[0].art).toEqual({});

    const raw = [{ id: 'a', name: 'Netflix', url: 'https://x', category: 'E',
      art: { 'hero-wide': { url: 'h' }, 'logo-transparent': { url: 'l', anchor: 'bottom-left' } } }];
    const out = parseCatalog(raw);
    expect(out[0].art['hero-wide']).toEqual({ url: 'h' });
    expect(out[0].art['logo-transparent']).toEqual({ url: 'l', anchor: 'bottom-left' });
  });
  it('accepts runnerType + installSource', () => {
    const raw = [{ id: 'discord', name: 'Discord', url: '', category: 'Apps',
      runnerType: 'flatpak', installSource: 'com.discordapp.Discord' }];
    const out = parseCatalog(raw);
    expect(out[0].runnerType).toBe('flatpak');
    expect(out[0].installSource).toBe('com.discordapp.Discord');
  });
});
