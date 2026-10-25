// @vitest-environment node
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { digest } from '../apply/mod-files';
import { prefetchTileArt, readTileArt } from './tile-art';

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});
async function cache() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'tile-art-')));
  roots.push(root);
  return join(root, 'art-cache');
}
const bytes = Buffer.from('png-bytes');
const entry = (b = bytes, url = 'https://cdn.example.com/a.png') => ({ url, sha256: digest(b), source: 'publisher' });

describe('getting a mod’s artwork onto this device before Steam is closed', () => {
  it('downloads each pinned image once, checks its hash, and points the art map at the local file', async () => {
    const dir = await cache();
    const fetchBytes = vi.fn(async () => bytes);
    const art = await prefetchTileArt({ capsule: entry(), icon: entry() }, { cacheDir: dir, fetchBytes });
    expect(art['capsule-wide']?.url).toBe(join(dir, 'tiles', `${digest(bytes)}.img`));
    expect(art['icon']?.url).toBe(art['capsule-wide']?.url);
    expect(await readFile(art['icon']!.url!)).toEqual(bytes);
    expect(Object.keys(art).sort()).toEqual(['capsule-wide', 'icon']);
    await prefetchTileArt({ capsule: entry() }, { cacheDir: dir, fetchBytes });
    expect(fetchBytes).toHaveBeenCalledTimes(1); // same bytes are one file, and the second run used the saved one
  });

  it('maps every kind to the slot Steam reads', async () => {
    const dir = await cache();
    const art = await prefetchTileArt({ cover: entry(), capsule: entry(), hero: entry(), logo: entry(), icon: entry() }, { cacheDir: dir, fetchBytes: async () => bytes });
    expect(Object.keys(art).sort()).toEqual(['capsule-wide', 'cover-2:3', 'hero-wide', 'icon', 'logo-transparent']);
  });

  it('drops an image that fails to download or is not the pinned bytes, and keeps the rest', async () => {
    const dir = await cache();
    const fetchBytes = vi.fn(async (url: string) => {
      if (url.endsWith('bad.png')) return Buffer.from('something else');
      if (url.endsWith('down.png')) throw new Error('offline');
      return bytes;
    });
    const art = await prefetchTileArt(
      { cover: entry(bytes, 'https://cdn.example.com/bad.png'), hero: entry(bytes, 'https://cdn.example.com/down.png'), icon: entry() },
      { cacheDir: dir, fetchBytes },
    );
    expect(Object.keys(art)).toEqual(['icon']);
  });

  it('returns nothing, without throwing, when there is no artwork or nothing can be saved', async () => {
    const dir = await cache();
    expect(await prefetchTileArt({}, { cacheDir: dir, fetchBytes: async () => bytes })).toEqual({});
    await mkdir(join(dir, '..'), { recursive: true });
    await writeFile(dir, 'a file where the folder should be');
    expect(await prefetchTileArt({ icon: entry() }, { cacheDir: dir, fetchBytes: async () => bytes })).toEqual({});
  });
});

describe('reading that artwork while Steam is closed', () => {
  it('reads only files inside the art cache and never uses the network', async () => {
    const dir = await cache();
    const art = await prefetchTileArt({ icon: entry() }, { cacheDir: dir, fetchBytes: async () => bytes });
    const read = readTileArt(dir);
    expect(await read(art['icon']!.url!)).toEqual(bytes);
    for (const bad of ['https://cdn.example.com/a.png', 'http://x/y', join(dir, '..', 'secret'), '/etc/passwd', 'tiles/x.img', join(dir, 'tiles', '..', '..', 'x')])
      await expect(read(bad), bad).rejects.toThrow();
  });

  it('refuses a link planted in the cache', async () => {
    const dir = await cache();
    await mkdir(join(dir, 'tiles'), { recursive: true });
    await writeFile(join(dir, '..', 'outside'), 'secret');
    await symlink(join(dir, '..', 'outside'), join(dir, 'tiles', 'x.img'));
    await expect(readTileArt(dir)(join(dir, 'tiles', 'x.img'))).rejects.toThrow();
  });
});
