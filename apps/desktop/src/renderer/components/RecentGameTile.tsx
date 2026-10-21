import { useEffect, useRef, useState } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { GameTileFace, formatFps, verdictFor } from '@novalite/rig-ui';
import { CoverArt } from './CoverArt';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
import { useRigResults } from '../lib/useRigResults';
import { formatLastPlayed } from '../lib/lastPlayed';
import { STORE_LABEL, gameArt } from '../lib/gameDisplay';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { isEditing } from '../input/navigation';
import { libraryIdentity, type GameLibraryEntry } from '@shared/types';

const DOT = { great: 'bg-great', playable: 'bg-playable', rough: 'bg-rough', untested: '', capped: 'bg-muted' } as const;

/** How the game runs here, on the tile: only when it has actually been measured. An untested
 *  game shows nothing (the detail page's readout says "Not benchmarked yet"), so the shelf isn't
 *  a wall of "Untested" pills for the long stretch before most games have a result. */
function FpsPill({ gameSlug }: { gameSlug: string | undefined }) {
  const res = useRigResults(gameSlug);
  if (res?.status !== 'ok') return null;
  const fps = formatFps(res.result.fpsAvg);
  // A capped result measures the display, not the rig: a floor ("≥N") with the neutral dot, never a
  // Great/Playable/Rough colour, matching the readout card's "at least N" and Capped chip.
  const capped = res.result.frameCapHz != null;
  return (
    <span title={capped ? `at least ${fps} fps on this rig (capped at the display)` : `${fps} fps average on this rig`}
      className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(6,7,9,0.72)] px-2 py-0.5 font-mono text-[0.68em] text-fg backdrop-blur-xs">
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${DOT[capped ? 'capped' : verdictFor(res.result.fpsAvg).tone]}`} />
      {capped ? `≥${fps}` : fps}
    </span>
  );
}

type ShelfGame = { entry: GameLibraryEntry; at?: string };

/** A game on Home's "Recently played" or "Installed here" shelf: the shared tile face inside
 *  LoadKit's controller-focusable button, like FocusableTile. Pressing it opens the game's page.
 *  A game played elsewhere (synced from the store account) says it is not installed here. */
export function RecentGameTile<G extends ShelfGame>({ game, onSelect, menuItems }: {
  game: G; onSelect: (g: G) => void;
  /** Right-click / controller secondary action menu; none when omitted. */
  menuItems?: ContextMenuItem[];
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey } = useFocusable({ onEnterPress: () => onSelect(game), onFocus: centerOnFocus });
  const onHoverFocus = useHoverFocus(focusKey);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const focusedRef = useRef(focused);
  useEffect(() => { focusedRef.current = focused; });
  const hasMenu = !!menuItems;
  useEffect(() => {
    if (!hasMenu) return;
    const openMenu = (event: KeyboardEvent) => {
      if (menu || !focusedRef.current || event.key !== 'x' || event.repeat || event.isComposing || isEditing(event.target)) return;
      event.preventDefault();
      const rect = ref.current?.getBoundingClientRect();
      if (rect) setMenu({ x: rect.left, y: rect.top });
    };
    window.addEventListener('keydown', openMenu);
    return () => window.removeEventListener('keydown', openMenu);
  }, [hasMenu, menu, ref]);
  const closeMenu = () => { setMenu(null); setFocus(focusKey); };
  const identity = libraryIdentity(game.entry);
  const subtitle = [STORE_LABEL[identity.store], game.entry.installed ? null : 'Not installed', game.at && formatLastPlayed(game.at)]
    .filter(Boolean).join(' · ');
  return (
    <div onContextMenu={menuItems ? (e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); } : undefined}>
    <button ref={ref} data-focusable="true" type="button" onClick={() => onSelect(game)} onMouseEnter={onHoverFocus}
      className={`focus-ring group block overflow-hidden rounded-tile border border-line bg-surface text-left
        transition hover:border-line-strong hover:shadow-[0_14px_34px_-18px_rgba(0,0,0,0.85)] ${focused ? 'is-focused' : ''}`}
      style={{ width: 'var(--tile)' }}>
      <GameTileFace className="transition duration-200 group-hover:brightness-[1.08]"
        title={identity.name} subtitle={subtitle}
        art={<CoverArt name={identity.name} art={gameArt(game.entry)} kind="cover-2:3" className="h-full w-full" />}
        topLeft={<FpsPill gameSlug={game.entry.game?.id} />} />
    </button>
    {menu && menuItems && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={closeMenu} />}
    </div>
  );
}
