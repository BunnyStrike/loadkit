import type { ReactNode } from 'react';
import type { AssetKind, ResolvedAsset } from '@shared/types';
import { CoverArt } from './CoverArt';
import { MotionArt } from './MotionArt';

type Art = Partial<Record<AssetKind, ResolvedAsset>>;

/**
 * Which wide art kind the hero band should paint: `hero-wide` (made for exactly this), then
 * `background`, then `capsule-wide`. `undefined` when none has a URL yet — a ref-only asset
 * counts as absent, the same rule CoverArt and featuredTileArt apply.
 */
export function heroArtKind(art: Art): AssetKind | undefined {
  return (['hero-wide', 'background', 'capsule-wide'] as const).find((k) => art[k]?.url);
}

/**
 * The top of a game's detail page: full-bleed art with the title set large over it, Steam
 * Big Picture-style, following the Game detail board of the Rig design language.
 *
 * With no wide art, the band falls back to the same generated cover a tile shows (CoverArt:
 * the title's hue plus its monogram), so the page and the tile that opened it match. If the
 * game has a real portrait cover but no wide art, that cover sits beside the title so the
 * user still sees the actual art.
 *
 * The art layer is deliberately NOT aria-hidden as a whole: CoverArt keeps its <img> reachable
 * by role queries (see its own note). The scrims are hidden individually instead.
 *
 * `top` is the slot above the title (the Back control); `children` go under the title (meta
 * lines and the action row). `wide` matches the content column below when the page has a side
 * rail (the "On this rig" readout), so the title lines up with the column under it.
 */
export function GameHero({ name, art, top, children, wide: wideColumn = false }: {
  name: string; art: Art; top?: ReactNode; children?: ReactNode; wide?: boolean;
}) {
  const wide = heroArtKind(art);
  const coverUrl = art['cover-2:3']?.url;
  return (
    <section data-testid="game-hero" className="relative isolate overflow-hidden">
      <div className="absolute inset-0 -z-10">
        <MotionArt name={name} art={art} kind={wide ?? 'hero-wide'} active={Boolean(wide)}
          className="absolute inset-0 h-full w-full" />
        {/* Two scrims: one from the left so the title and actions read on any art, one from
            the bottom so the band dissolves into the page instead of ending on a hard edge. */}
        <div aria-hidden className="absolute inset-0 bg-gradient-to-r from-[rgba(10,12,15,0.88)] via-[rgba(10,12,15,0.45)] to-transparent" />
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-bg to-transparent" />
      </div>
      <div className={`mx-auto flex w-full ${wideColumn ? 'max-w-[72rem]' : 'max-w-[52rem]'} flex-col px-5 pb-6 pt-5`}
        style={{ minHeight: 'clamp(15em, 40vh, 28em)' }}>
        {top ? <div className="flex">{top}</div> : null}
        <div className="mt-auto flex items-end gap-5 pt-12">
          {!wide && coverUrl ? (
            <CoverArt name={name} art={art} kind="cover-2:3"
              className="aspect-[2/3] w-[7rem] shrink-0 rounded-sm2 border border-line-strong shadow-[0_18px_40px_-16px_rgba(0,0,0,0.85)]" />
          ) : null}
          <div className="min-w-0">
            <h1 className="font-display text-[2.6em] font-bold leading-[0.95] text-balance break-words text-fg">{name}</h1>
            {children}
          </div>
        </div>
      </div>
    </section>
  );
}
