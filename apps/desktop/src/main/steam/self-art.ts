import type { ArtMap } from './artwork';

/** Loadkit's own library art, bundled rather than fetched: this is our own identity, so it
 *  must work offline and stay atomic with the version that shipped it.
 *
 *  These urls are RELATIVE on purpose. `fetchBuf` (src/main/index.ts) only goes to the network
 *  for `http(s)://`; anything else resolves through `rendererAssetPath`, which maps to
 *  `src/renderer/<rel>` in dev and `process.resourcesPath/<rel>` when packaged. So the same
 *  string works in both, and no network is ever touched.
 *
 *  All five sources are PNG. `pushArtwork` re-encodes per slot, so a JPEG source would be
 *  encoded to JPEG twice. */
export const LOADKIT_ART: ArtMap = {
  'cover-2:3': { url: 'steamart/cover.png' },
  'capsule-wide': { url: 'steamart/capsule.png' },
  'hero-wide': { url: 'steamart/hero.png' },
  'logo-transparent': { url: 'steamart/logo.png' },
  icon: { url: 'steamart/icon.png' },
};
