import { describe, it, expect } from 'vitest';
import { parseCatalog } from './schema';

describe('parseCatalog', () => {
  it('accepts a valid entry array', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://netflix.com',
      coverUrl: 'covers/a.png', category: 'Entertainment' }];
    expect(parseCatalog(raw)).toHaveLength(1);
    expect(parseCatalog(raw)[0].name).toBe('Netflix');
  });
  it('drops malformed entries but keeps valid ones', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://x', coverUrl: 'c', category: 'E' },
      { id: 'b' /* missing fields */ }];
    expect(parseCatalog(raw)).toHaveLength(1);
  });
  it('returns [] for non-array input', () => {
    expect(parseCatalog(null)).toEqual([]);
    expect(parseCatalog({})).toEqual([]);
  });
  it('accepts optional heroUrl/logoUrl', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://x', coverUrl: 'c', category: 'E',
      heroUrl: 'h', logoUrl: 'l' }];
    const out = parseCatalog(raw);
    expect(out[0].heroUrl).toBe('h');
    expect(out[0].logoUrl).toBe('l');
  });
  it('accepts runnerType + installSource', () => {
    const raw = [{ id: 'discord', name: 'Discord', url: '', coverUrl: 'c', category: 'Apps',
      runnerType: 'flatpak', installSource: 'com.discordapp.Discord' }];
    const out = parseCatalog(raw);
    expect(out[0].runnerType).toBe('flatpak');
    expect(out[0].installSource).toBe('com.discordapp.Discord');
  });
});
