import { useState } from 'react';
import type { AssetKind, ResolvedAsset } from '@shared/types';

/**
 * Cover image with a deterministic gradient + initials fallback, so a catalog
 * entry whose cover asset is missing (all seed entries today) still renders as an
 * intentional tile rather than a blank box. The real image layers on top when it
 * loads; onError reveals the fallback.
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
      style={{
        background: `radial-gradient(120% 100% at 25% 15%, hsl(${hue} 62% 30%), hsl(${(hue + 44) % 360} 60% 12%) 70%)`,
      }}
    >
      {/* diagonal sheen for depth — aria-hidden individually (not on the wrapper) so a real
          <img role="presentation"> inside is still reachable by role queries. */}
      <div aria-hidden className="absolute inset-0 opacity-40"
        style={{ background: 'linear-gradient(125deg, rgba(255,255,255,0.14), transparent 42%)' }} />
      <span aria-hidden className="absolute inset-0 grid place-items-center font-display font-bold text-white/80"
        style={{ fontSize: 'clamp(1.6rem, 26%, 3.4rem)', letterSpacing: '0.04em', textShadow: '0 2px 14px rgba(0,0,0,0.4)' }}>
        {initials}
      </span>
      {src && failedSrc !== src && (
        <img src={src} alt="" role="presentation" onError={() => setFailedSrc(src)} loading="lazy" referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}
