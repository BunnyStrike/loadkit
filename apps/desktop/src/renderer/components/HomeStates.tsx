import type { ReactNode } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
import { STORE_LABEL } from '../lib/gameDisplay';
import type { LibrarySummary } from '../lib/useHomeGames';

// Home's states besides its game shelves: the first run (nothing connected, nothing installed),
// the "Your library" cards that replaced the bare "Apps" label + All apps button (a heading with
// no tiles under it, the 2026-10-19 empty-Home report), and the skeleton while the library scans.
// Drawn on the design canvas, board "Home: first run + loading".

export const FIRST_RUN_FOCUS_KEY = 'home::connect-steam';
export const BROWSE_FOCUS_KEYS = { games: 'home::browse-games', apps: 'home::browse-apps', guides: 'home::browse-guides' } as const;

const SECTION_TITLE = 'font-display text-[0.9em] font-semibold uppercase tracking-[0.14em] text-muted';

/** A big focusable card. Its own component so a Norigin registration exists only when the card
 *  does (see Shelf's note on node-less focusables). */
function HomeCard({ focusKey, onPress, className = '', children }: {
  focusKey?: string; onPress: () => void; className?: string; children: ReactNode;
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey: key } = useFocusable({ focusKey, onEnterPress: onPress, onFocus: centerOnFocus });
  const onHoverFocus = useHoverFocus(key);
  return (
    <button ref={ref} type="button" data-focusable="true" onClick={onPress} onMouseEnter={onHoverFocus}
      className={`focus-ring flex min-w-0 flex-[1_1_15em] flex-col gap-2 rounded-tile border border-line bg-surface p-[1.2em]
        text-left transition hover:border-line-strong ${focused ? 'is-focused' : ''} ${className}`}>
      {children}
    </button>
  );
}

const STORES = [
  { key: 'steam', name: 'Steam', mark: 'S', markClass: 'bg-[#1b2838] text-[#c7d5e0]',
    blurb: 'Link your account to see every game you own, played or not, and pick up where you left off.' },
  { key: 'epic', name: 'Epic', mark: 'E', markClass: 'bg-[#2a2a2a] text-white',
    blurb: 'Loadkit installs and runs Epic games. Already using Heroic? Its installs come along.' },
  { key: 'gog', name: 'GOG', mark: 'G', markClass: 'bg-[#5a2a7a] text-white',
    blurb: 'Bring in your GOG library. Sign-in stays on this device.' },
] as const;

/** Nothing connected and nothing installed: where the games are, not an empty page. Every store
 *  card opens the account screen (or sign-in first), where each store's connect flow lives. */
export function FirstRun({ onConnect, onAddGame }: { onConnect: () => void; onAddGame?: () => void }) {
  return (
    <section aria-labelledby="home-first-run" className="mx-shell mb-10 mt-6 flex flex-col gap-6">
      <div className="flex max-w-[40em] flex-col gap-2.5">
        <p className="font-mono text-[0.72em] uppercase tracking-[0.16em] text-accent">Welcome to Loadkit</p>
        <h2 id="home-first-run" className="font-display text-[2.4em] font-bold leading-[1.05] text-fg">Let's find your games.</h2>
        <p className="text-[1em] leading-relaxed text-fg-2">
          We looked on this device and found none yet. Connect your stores and everything lands in one library, with fixes
          and benchmarks where we have them.
        </p>
      </div>
      <div className="flex flex-wrap gap-[var(--gap)]">
        {STORES.map((s, i) => (
          <HomeCard key={s.key} focusKey={i === 0 ? FIRST_RUN_FOCUS_KEY : undefined} onPress={onConnect}>
            <span className="flex items-center gap-3">
              <span aria-hidden className={`grid h-10 w-10 place-items-center rounded-sm2 font-display font-bold ${s.markClass}`}>{s.mark}</span>
              <span className="flex flex-col">
                <span className="font-semibold text-fg">{s.name}</span>
                <span className="text-[0.8em] text-muted">Not connected</span>
              </span>
            </span>
            <span className="text-[0.85em] leading-normal text-muted">{s.blurb}</span>
            <span className="mt-auto pt-2 text-[0.9em] font-semibold text-accent">Connect {s.name}</span>
          </HomeCard>
        ))}
        {onAddGame ? (
          <HomeCard onPress={onAddGame} className="border-dashed bg-transparent">
            <span className="flex items-center gap-3">
              <span aria-hidden className="grid h-10 w-10 place-items-center rounded-sm2 bg-surface font-display font-bold text-fg-2">+</span>
              <span className="font-semibold text-fg">Anything else</span>
            </span>
            <span className="text-[0.85em] leading-normal text-muted">Pick any game's executable and it joins your library.</span>
            <span className="mt-auto pt-2 text-[0.9em] font-semibold text-fg-2">Add a game</span>
          </HomeCard>
        ) : null}
      </div>
    </section>
  );
}

/** "Your library": the way into each tab, as cards. Only the cards that have somewhere to go are
 *  drawn, and the section is not drawn at all without one, so its heading always has tiles. */
export function LibraryCards({ summary, onOpenGames, onOpenApps, onOpenGuides }: {
  /** Absent when there is no game library to count (no bridge): the card just says Games. */
  summary?: LibrarySummary;
  onOpenGames?: () => void;
  onOpenApps?: () => void;
  onOpenGuides?: () => void;
}) {
  if (!onOpenGames && !onOpenApps && !onOpenGuides) return null;
  const stores = summary?.byStore.map(([store, n]) => `${STORE_LABEL[store]} ${n.toLocaleString('en-US')}`).join(' · ');
  return (
    <section aria-labelledby="home-library" className="mb-8">
      <h2 id="home-library" className={`mb-3 px-shell ${SECTION_TITLE}`}>Your library</h2>
      <div className="flex flex-wrap gap-[var(--gap)] px-shell">
        {onOpenGames ? (
          <HomeCard focusKey={BROWSE_FOCUS_KEYS.games} onPress={onOpenGames} className="border-accent/35">
            <span className="font-display text-[1.6em] font-bold leading-none text-fg">
              {summary && summary.total > 0 ? `${summary.total.toLocaleString('en-US')} ${summary.total === 1 ? 'game' : 'games'}` : 'Games'}
            </span>
            {stores ? <span className="text-[0.85em] text-muted">{stores}</span> : null}
            <span className="mt-auto pt-1 text-[0.9em] font-semibold text-accent">Browse all games</span>
          </HomeCard>
        ) : null}
        {onOpenApps ? (
          <HomeCard focusKey={BROWSE_FOCUS_KEYS.apps} onPress={onOpenApps}>
            <span className="font-semibold text-fg">Apps</span>
            <span className="text-[0.85em] text-muted">Launchers, streaming and tools for this device</span>
          </HomeCard>
        ) : null}
        {onOpenGuides ? (
          <HomeCard focusKey={BROWSE_FOCUS_KEYS.guides} onPress={onOpenGuides}>
            <span className="font-semibold text-fg">Guides</span>
            <span className="text-[0.85em] text-muted">Set-up walkthroughs from the Rig team</span>
          </HomeCard>
        ) : null}
      </div>
    </section>
  );
}

/** While the first library scan runs: the banner and a shelf's shape, instead of blank padding. */
export function HomeSkeleton() {
  return (
    <section data-testid="home-skeleton" aria-busy="true" aria-label="Loading your games" className="mb-8 mt-5">
      <div className="skeleton mx-shell mb-8 rounded-tile border border-line" style={{ height: 'clamp(15em, 34vh, 21em)' }} />
      <div className="skeleton mx-shell mb-3 h-3 w-40 rounded-full" />
      <div className="flex gap-[var(--gap)] overflow-hidden px-shell">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="skeleton aspect-[2/3] shrink-0 rounded-tile border border-line" style={{ width: 'var(--tile)' }} />
        ))}
      </div>
    </section>
  );
}
