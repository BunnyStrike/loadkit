import { useState } from 'react';
import type { AssetKind, ResolvedAsset } from '@shared/types';

/**
 * Cover image with a generated fallback, so a catalog entry whose cover asset is missing (all
 * seed entries today) still renders as an intentional tile rather than a blank box. The real
 * image layers on top when it loads; onError reveals the fallback.
 *
 * The generated cover follows the Night face of the Rig design language: a solid deep field
 * whose hue is hashed from the title (so a title always gets the same colour), with an
 * oversized monogram cropped off the top-right corner. It sits top-right because every tile
 * darkens its bottom edge and sets the title there; a monogram at the bottom would be buried
 * under that scrim. No gradient wash and no sheen: chrome stays quiet so art carries colour.
 *
 * `art` carries the unified asset map (kind -> ResolvedAsset); `kind` picks which slot this
 * instance renders. A `ref`-only asset (no `url` yet) has nothing displayable until a later
 * task resolves it locally, so it renders the fallback too — never an <img> with an empty src.
 */
export function CoverArt({ name, art, kind, className }: {
  name: string; art: Partial<Record<AssetKind, ResolvedAsset>>; kind: AssetKind; className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | undefined>();
  const src = art[kind]?.url;
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  // One letter per word for a multi-word title ("Amazon Luna" -> AL); for a SINGLE word, the
  // first two letters ("Crunchyroll" -> CR) rather than one. A grid of lone letters reads as
  // broken rendering, not as an intentional fallback — and with the seed catalog shipping no
  // cover art, this monogram is what a user actually sees on most of the library.
  const words = name.split(/\s+/).filter(Boolean);
  const initials =
    (words.length === 1 ? words[0].slice(0, 2) : words.map((w) => w[0]).join('').slice(0, 2))
      .toUpperCase() || '?';
  return (
    <div
      className={`relative overflow-hidden ${className ?? ''}`}
      // `containerType: size` lets the monogram size itself off this box (cqi/cqb) rather than
      // the inherited font-size, so it reads the same on a 7rem thumbnail, a TV tile and a
      // 16:9 featured tile. Every caller gives this box a definite size (aspect-ratio + width,
      // or absolute insets), which size containment requires.
      style={{ background: `hsl(${hue} 46% 21%)`, containerType: 'size' }}
    >
      <span aria-hidden className="pointer-events-none absolute font-display font-bold leading-[0.8] text-white/[0.13]"
        style={{
          right: '-0.06em', top: '-0.1em', letterSpacing: '-0.04em',
          // A lone letter can run larger than a pair and still stay mostly inside the tile.
          fontSize: initials.length === 1 ? 'min(118cqi, 86cqb)' : 'min(74cqi, 86cqb)',
        }}>
        {initials}
      </span>
      {src && failedSrc !== src && (
        <img src={src} alt="" role="presentation" onError={() => setFailedSrc(src)} loading="lazy" referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}
