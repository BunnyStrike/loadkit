// @vitest-environment node
import { mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModRelease } from '../../shared/mods';
import { digest } from '../apply/mod-files';
import { artUrlFor, resolveRealPathForUrl } from '../art/protocol';
import { createModArt } from './art-cache';
import { THEY_HUNGER } from './__fixtures__/they-hunger';
import { tileArtPath } from './tile-art';

// artUrlFor and the guard are real; only Electron's two modules are not loadable here.
vi.mock('electron', () => ({ protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() }, net: { fetch: vi.fn() } }));

const roots: string[] = [];
afterEach(async () => { for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true }); });
async function cache() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-art-')));
  roots.push(root);
  return join(root, 'art-cache');
}
const bytes = Buffer.from('cover-bytes');
const release = (b = bytes, url = 'https://publisher.example/cover.jpg'): ModRelease => ({
  ...THEY_HUNGER,
  artwork: { cover: { url, sha256: digest(b), source: 'RTSL' }, hero: { url: 'https://publisher.example/hero.jpg', sha256: digest(Buffer.from('hero')), source: 'RTSL' } },
});
// Enough for work that only fails or does nothing. Saving a file has no upper limit on a busy machine: wait for its result instead.
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('mod artwork for the renderer', () => {
  it('has no address for an image that is not saved yet, and never the publisher’s', async () => {
    const dir = await cache();
    const art = createModArt({ cacheDir: dir, fetchBytes: vi.fn(async () => bytes), toUrl: artUrlFor });
    expect(art.urls(release())).toEqual({});
  });

  it('fetches in the background, checks the hash, and then hands out a loadkit-art address of the saved file', async () => {
    const dir = await cache();
    const fetchBytes = vi.fn(async (url: string) => (url.endsWith('cover.jpg') ? bytes : Buffer.from('hero')));
    const art = createModArt({ cacheDir: dir, fetchBytes, toUrl: artUrlFor });
    art.ensure([release()]);
    await vi.waitFor(() => expect(art.urls(release()).cover).toBeDefined());
    const urls = art.urls(release());
    expect(urls.cover).toBe(artUrlFor(tileArtPath(dir, digest(bytes))));
    expect(urls.cover).toMatch(/^loadkit-art:\/\//);
    expect(JSON.stringify(urls)).not.toContain('publisher.example');
    // The address is one the art protocol will serve: the saved file is inside the art cache it is allowed to read.
    expect(resolveRealPathForUrl(urls.cover!, [dir])).toBe(tileArtPath(dir, digest(bytes)));
  });

  it('keeps nothing and says why when the bytes are not the pinned ones: the page falls back to Half-Life’s art', async () => {
    const dir = await cache();
    const warn = vi.fn();
    const art = createModArt({ cacheDir: dir, fetchBytes: vi.fn(async () => Buffer.from('something else')), toUrl: artUrlFor, warn });
    art.ensure([release()]);
    await settled();
    expect(art.urls(release())).toEqual({});
    expect(await readdir(join(dir, 'tiles')).catch(() => [])).toEqual([]); // not kept
    await expect(stat(tileArtPath(dir, digest(bytes)))).rejects.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('is not the image the catalog pinned'));
  });

  it('logs a download that failed and leaves the fallback', async () => {
    const dir = await cache();
    const warn = vi.fn();
    const art = createModArt({ cacheDir: dir, fetchBytes: vi.fn(async () => { throw new Error('offline'); }), toUrl: artUrlFor, warn });
    art.ensure([release()]);
    await settled();
    expect(art.urls(release())).toEqual({});
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('offline'));
  });

  it('shares one fetch between calls for the same release, and tries a failed one again only after a while', async () => {
    const dir = await cache();
    let now = 1_000;
    let fail = true;
    const fetchBytes = vi.fn(async () => { if (fail) throw new Error('offline'); return bytes; });
    const art = createModArt({ cacheDir: dir, fetchBytes, toUrl: artUrlFor, now: () => now });
    art.ensure([release()]);
    art.ensure([release()]); // while the first is still running
    await settled();
    const firstRound = fetchBytes.mock.calls.length; // cover + hero, once each
    expect(firstRound).toBe(2);
    art.ensure([release()]); // too soon
    await settled();
    expect(fetchBytes).toHaveBeenCalledTimes(firstRound);
    now += 11 * 60 * 1000;
    fail = false;
    art.ensure([release()]);
    await vi.waitFor(() => expect(art.urls(release()).cover).toBeDefined());
    expect(fetchBytes.mock.calls.length).toBeGreaterThan(firstRound);
  });

  it('does nothing once everything the page draws is saved', async () => {
    const dir = await cache();
    const fetchBytes = vi.fn(async (url: string) => (url.endsWith('cover.jpg') ? bytes : Buffer.from('hero')));
    const art = createModArt({ cacheDir: dir, fetchBytes, toUrl: artUrlFor });
    art.ensure([release()]);
    await vi.waitFor(() => expect(Object.keys(art.urls(release()))).toEqual(expect.arrayContaining(['cover', 'hero'])));
    fetchBytes.mockClear();
    art.ensure([release()]);
    await settled();
    expect(fetchBytes).not.toHaveBeenCalled();
  });

  it('has nothing to do for a release with no artwork', async () => {
    const dir = await cache();
    const fetchBytes = vi.fn();
    createModArt({ cacheDir: dir, fetchBytes, toUrl: artUrlFor }).ensure([{ ...THEY_HUNGER, artwork: {} }]);
    await settled();
    expect(fetchBytes).not.toHaveBeenCalled();
  });
});
