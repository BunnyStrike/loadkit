import { describe, it, expect, vi } from 'vitest';
import { resolveArt, pushArtwork, removeArtwork } from './artwork';

const deps = () => {
  const written: string[] = [];
  return {
    written,
    fetchBuf: vi.fn(async () => Buffer.from('img')),
    toJpeg: (b: Buffer) => b,
    write: (p: string) => { written.push(p); },
    exists: () => false,
    remove: vi.fn(),
  };
};

describe('artwork', () => {
  it('resolveArt maps entry url fields', () => {
    const art = { 'cover-2:3': { url: 'c' }, 'hero-wide': { url: 'h' }, 'logo-transparent': { url: 'l' } };
    expect(resolveArt({ art } as any)).toEqual({ cover: 'c', hero: 'h', logo: 'l' });
  });
  it('pushArtwork writes the right grid filenames for present art', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', { cover: 'c', hero: 'h', logo: 'l' }, d);
    expect(d.written.sort()).toEqual(['/grid/42.jpg', '/grid/42_hero.jpg', '/grid/42_logo.jpg', '/grid/42p.jpg'].sort());
  });
  it('pushArtwork skips missing art urls', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', { cover: 'c' }, d); // only cover
    expect(d.written).toEqual(['/grid/42p.jpg']);
  });
  it('removeArtwork deletes all grid files incl. big-picture id', () => {
    const d = deps();
    removeArtwork('/grid', '42', '999', d);
    expect((d.remove as any).mock.calls.map((c: any[]) => c[0]).sort())
      .toEqual(['/grid/42.jpg', '/grid/42_hero.jpg', '/grid/42_logo.jpg', '/grid/42p.jpg', '/grid/999.jpg'].sort());
  });
});
