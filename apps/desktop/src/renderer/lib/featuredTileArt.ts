import type { AppEntry, AssetKind } from '@shared/types';

export interface FeaturedTileArt {
  kind: AssetKind;
}

/**
 * Which art kind FocusableTile's `featured` variant should render: `capsule-wide` (the asset
 * kind purpose-built for a horizontal featured tile, ~2.14:1) first, `hero-wide` (~3.1:1, still
 * meaningfully wider than the standard 2:3 cover) next, falling back to the ordinary `cover-2:3`
 * when neither resolves — most seed entries today. Same "a ref-only asset (no `url` yet) is
 * absent" rule CoverArt/MotionArt/heroArt already apply: `entry.art[kind]?.url`, never
 * `entry.art[kind]` alone, so a not-yet-locally-resolved wide asset doesn't win over a cover
 * that actually has something to show.
 */
export function featuredTileArt(entry: AppEntry): FeaturedTileArt {
  if (entry.art['capsule-wide']?.url) return { kind: 'capsule-wide' };
  if (entry.art['hero-wide']?.url) return { kind: 'hero-wide' };
  return { kind: 'cover-2:3' };
}
