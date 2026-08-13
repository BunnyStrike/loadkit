import type { AppEntry } from '@shared/types';

export interface HeroArt {
  backdrop: { url: string } | null;
  logo: { url: string } | null;
  useBlurCoverFallback: boolean;
}

/**
 * What the hero should show for a given entry, decided once and read by FeaturedHero rather
 * than duplicating the art-map access logic there. Same access path as CoverArt/MotionArt
 * (`entry.art[kind]?.url`): a `ref`-only asset (not yet resolved locally) has nothing
 * displayable, same as those two components treat it, so it's absent here too — never a
 * backdrop/logo pointed at an empty src.
 */
export function heroArt(entry: AppEntry): HeroArt {
  const heroUrl = entry.art['hero-wide']?.url;
  const logoUrl = entry.art['logo-transparent']?.url;
  return {
    backdrop: heroUrl ? { url: heroUrl } : null,
    logo: logoUrl ? { url: logoUrl } : null,
    // No hero-wide -> fall back to today's blurred 2:3 cover treatment, regardless of whether
    // a cover itself resolves (CoverArt's own gradient+initials fallback handles that layer).
    useBlurCoverFallback: !heroUrl,
  };
}
