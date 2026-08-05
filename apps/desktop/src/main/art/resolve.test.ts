import { describe, expect, it } from 'vitest';
import { resolveArtForEntry } from './resolve';
import { artUrlFor } from './protocol';

const ctx = {
  steamAppId: '620',
  cache: { 'cover-2:3': '/cache/620/library_600x900.jpg', 'capsule-wide': '/cache/620/header.jpg' },
  fetchToCache: async (ref: string) => `/art-cache/${ref}.png`,
  communityEnabled: false,
};

describe('resolveArtForEntry', () => {
  it('prefers a hosted asset over the Steam cache', async () => {
    const art = await resolveArtForEntry({ 'cover-2:3': { url: 'https://cdn/ours.png' } }, ctx);
    expect(art['cover-2:3']?.url).toBe('https://cdn/ours.png');
  });

  it('falls back to the local Steam cache when we host nothing', async () => {
    const art = await resolveArtForEntry({}, ctx);
    // Not a literal 'file://...' string — that was flagged in Task 8's review as an unstable
    // contract. The stable contract is "whatever artUrlFor produces for this cache path",
    // served over the guarded loadkit-art:// scheme (see art/protocol.ts).
    expect(art['cover-2:3']?.url).toBe(artUrlFor('/cache/620/library_600x900.jpg'));
    expect(art['capsule-wide']?.url).toBe(artUrlFor('/cache/620/header.jpg'));
  });

  // The community source stays OFF until SteamGridDB's API terms have been read. The enum
  // value exists so turning it on later is additive — but it must not fetch today.
  it('does NOT fetch a community ref while the source is disabled', async () => {
    const art = await resolveArtForEntry({ 'hero-wide': { ref: 'sgdb:1', source: 'steamgriddb' } }, ctx);
    expect(art['hero-wide']).toBeUndefined();
  });

  it('fetches a community ref once enabled', async () => {
    const art = await resolveArtForEntry(
      { 'hero-wide': { ref: 'sgdb:1', source: 'steamgriddb' } },
      { ...ctx, communityEnabled: true },
    );
    expect(art['hero-wide']?.url).toBe('/art-cache/sgdb:1.png');
  });

  it('drops a kind it cannot resolve rather than emitting an empty url', async () => {
    const art = await resolveArtForEntry({ background: { ref: 'x', source: 'store-cdn' } }, ctx);
    expect(art.background).toBeUndefined();
  });
});
