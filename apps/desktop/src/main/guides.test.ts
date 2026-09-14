import { describe, it, expect, vi } from 'vitest';
import { fetchLiveGuides, loadGuides, parseGuidesCache, GUIDES_CACHE_VERSION } from './guides';
import type { GuideEntry } from '../shared/types';

const guide = (over: Partial<GuideEntry> = {}): GuideEntry => ({
  slug: 'proton', title: 'Proton on the Deck', summary: 'Pick a version.', body: '# Step 1', ...over,
});

const jsonRes = (body: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => body }) as Response;

/** An in-memory stand-in for the on-disk cache file. */
function cacheStub(initial: string | null = null) {
  let contents = initial;
  return {
    readCache: vi.fn(async () => contents),
    writeCache: vi.fn(async (c: string) => { contents = c; }),
    get contents() { return contents; },
  };
}

describe('fetchLiveGuides', () => {
  it('returns the guides a healthy feed serves', async () => {
    const guides = await fetchLiveGuides('u', { fetchImpl: async () => jsonRes({ guides: [guide()] }) });
    expect(guides).toEqual([guide()]);
  });

  it('throws on a non-200', async () => {
    await expect(fetchLiveGuides('u', { fetchImpl: async () => jsonRes({}, false, 503) }))
      .rejects.toThrow(/503/);
  });

  it('throws when the body has no guides array', async () => {
    await expect(fetchLiveGuides('u', { fetchImpl: async () => jsonRes({ nope: 1 }) }))
      .rejects.toThrow(/no guides array/);
  });

  // THE ONE THAT PROTECTS THE CACHE. The feed fails open with an empty list rather than 500ing,
  // so without this flag a DB outage is byte-identical to "there are no guides" — and loadGuides
  // would write that emptiness over a good on-disk copy.
  it('throws when the feed reports itself degraded, even though it answered 200 with a list', async () => {
    await expect(fetchLiveGuides('u', { fetchImpl: async () => jsonRes({ guides: [], degraded: true }) }))
      .rejects.toThrow(/degraded/);
  });

  it('drops a malformed guide rather than serving one that renders blank', async () => {
    const guides = await fetchLiveGuides('u', {
      fetchImpl: async () => jsonRes({ guides: [guide(), { slug: 'x', title: 'y' }, null, guide({ slug: 'b', body: '' })] }),
    });
    expect(guides.map((g) => g.slug)).toEqual(['proton']);
  });
});

describe('parseGuidesCache', () => {
  it('round-trips a well-formed file', () => {
    const raw = JSON.stringify({ version: GUIDES_CACHE_VERSION, fetchedAt: 123, guides: [guide()] });
    expect(parseGuidesCache(raw)).toEqual({ version: 1, fetchedAt: 123, guides: [guide()] });
  });

  it('rejects unparseable, wrong-version, or shapeless files rather than throwing', () => {
    expect(parseGuidesCache('{nope')).toBeNull();
    expect(parseGuidesCache(JSON.stringify({ version: 99, fetchedAt: 1, guides: [] }))).toBeNull();
    expect(parseGuidesCache(JSON.stringify({ version: 1, guides: [] }))).toBeNull();
    expect(parseGuidesCache(JSON.stringify({ version: 1, fetchedAt: 1 }))).toBeNull();
  });
});

describe('loadGuides', () => {
  it('serves a live fetch and writes it to the cache', async () => {
    const cache = cacheStub();
    const res = await loadGuides({
      fetchImpl: async () => jsonRes({ guides: [guide()] }), now: () => 1000, ...cache,
    });
    expect(res).toEqual({ guides: [guide()], source: 'live', fetchedAt: 1000 });
    expect(parseGuidesCache(cache.contents!)).toMatchObject({ fetchedAt: 1000 });
  });

  // The behaviour the whole design exists for: a couch, no wifi, a fresh process. The user must
  // still have the guides they had yesterday, and must be TOLD they are the cached ones.
  it('falls back to the on-disk cache when the fetch fails, and says the guides are stale', async () => {
    const cache = cacheStub(JSON.stringify({ version: 1, fetchedAt: 500, guides: [guide()] }));
    const res = await loadGuides({
      fetchImpl: async () => { throw new Error('offline'); }, now: () => 9000, ...cache,
    });
    expect(res).toEqual({ guides: [guide()], source: 'cache', fetchedAt: 500 });
  });

  // The regression this guards against is silent and destructive: a degraded feed answers 200
  // with an empty list, and a naive implementation caches it — the user's guides vanish while
  // the server looks fine. See `fail-soft-ai-erases-data-on-outage`.
  it('does NOT overwrite the cache when the feed is degraded', async () => {
    const good = JSON.stringify({ version: 1, fetchedAt: 500, guides: [guide()] });
    const cache = cacheStub(good);
    const res = await loadGuides({
      fetchImpl: async () => jsonRes({ guides: [], degraded: true }), now: () => 9000, ...cache,
    });
    expect(res.guides).toEqual([guide()]);
    expect(res.source).toBe('cache');
    expect(cache.writeCache).not.toHaveBeenCalled();
    expect(cache.contents).toBe(good);
  });

  // "unavailable" is NOT "there are no guides" — the UI has to be able to tell them apart, or a
  // first launch with no wifi silently claims the operator has published nothing.
  it('reports unavailable when the fetch fails and nothing is cached', async () => {
    const cache = cacheStub(null);
    const res = await loadGuides({ fetchImpl: async () => { throw new Error('offline'); }, ...cache });
    expect(res).toEqual({ guides: [], source: 'unavailable' });
  });

  it('distinguishes an empty live answer from unavailable', async () => {
    const cache = cacheStub();
    const res = await loadGuides({ fetchImpl: async () => jsonRes({ guides: [] }), now: () => 1, ...cache });
    expect(res).toEqual({ guides: [], source: 'live', fetchedAt: 1 });
  });

  // A read-only or full disk must cost the cache, not the guides that are already in hand.
  it('still serves a live fetch when the cache write fails', async () => {
    const res = await loadGuides({
      fetchImpl: async () => jsonRes({ guides: [guide()] }), now: () => 1,
      readCache: async () => null,
      writeCache: async () => { throw new Error('read-only fs'); },
    });
    expect(res.source).toBe('live');
    expect(res.guides).toEqual([guide()]);
  });

  it('survives a corrupt cache file rather than throwing', async () => {
    const cache = cacheStub('{ not json');
    const res = await loadGuides({ fetchImpl: async () => { throw new Error('offline'); }, ...cache });
    expect(res.source).toBe('unavailable');
  });
});
