import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { GameTileFace } from '@novalite/rig-ui';
import { libraryIdentity, type GameLibraryEntry } from '@shared/types';
import { CoverArt } from './CoverArt';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
import { STORE_LABEL, gameArt } from '../lib/gameDisplay';
import { helpBadge } from '../lib/gameHelp';

/** A game on Home's "Loadkit can help with" shelf: what Loadkit has for it, on the cover. */
export function HelpWithTile({ entry, onSelect }: { entry: GameLibraryEntry; onSelect: (e: GameLibraryEntry) => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey } = useFocusable({ onEnterPress: () => onSelect(entry), onFocus: centerOnFocus });
  const onHoverFocus = useHoverFocus(focusKey);
  const identity = libraryIdentity(entry);
  const subtitle = `${entry.installed ? 'Installed' : 'Not installed'} · ${STORE_LABEL[identity.store]}`;
  const badge = helpBadge(entry);
  return (
    <button ref={ref} data-focusable="true" type="button" onClick={() => onSelect(entry)} onMouseEnter={onHoverFocus}
      className={`focus-ring group block overflow-hidden rounded-tile border border-line bg-surface text-left
        transition hover:border-line-strong ${focused ? 'is-focused' : ''}`}
      style={{ width: 'var(--tile)' }}>
      <GameTileFace className="transition duration-200 group-hover:brightness-[1.08]"
        title={identity.name} subtitle={subtitle}
        art={<CoverArt name={identity.name} art={gameArt(entry)} kind="cover-2:3" className="h-full w-full" />}
        topLeft={badge ? <span className="rounded-full bg-accent px-2 py-0.5 font-mono text-[0.62em] font-bold text-accent-ink">{badge}</span> : null} />
    </button>
  );
}
