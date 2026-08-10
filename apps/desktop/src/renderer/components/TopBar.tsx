import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { ReactNode } from 'react';
import type { UpdateStatus } from '../../shared/types';
import { SearchField } from './SearchField';
import { UpdateStatusLine } from './UpdateStatusLine';

function NavButton({ label, icon, active, onPress }: {
  label: string; icon?: ReactNode; active?: boolean; onPress: () => void;
}) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button
      ref={ref}
      onClick={onPress}
      className={`focus-ring group flex items-center gap-2 rounded-sm2 px-3.5 py-2 font-display text-[0.8em]
        font-medium uppercase tracking-wider transition-colors
        ${active ? 'text-accent' : 'text-muted hover:text-fg'} ${focused ? 'is-focused' : ''}`}
    >
      {icon && <span className="opacity-90">{icon}</span>}
      <span>{label}</span>
      {active && <span className="ml-1 h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_8px_var(--accent-glow)]" />}
    </button>
  );
}

const GearIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);
const GridIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" />
  </svg>
);
const UserIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="12" cy="8" r="4" /><path d="M4 21v-1a6 6 0 0 1 12 0v1" />
  </svg>
);
const WrenchIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L2 19l3 3 7.3-7.3a4 4 0 0 0 5.4-5.4l-2.8 2.8-2-2z" />
  </svg>
);

export function TopBar({ route, search, updateStatus, onHome, onGames, onSettings, onAccount }: {
  route: string;
  /** Omitted on every route that has nothing to search — a box that filters nothing is worse
   *  than no box, and on a controller it is one more thing to navigate past. */
  search?: { value: string; onChange: (v: string) => void };
  updateStatus?: UpdateStatus;
  onHome: () => void; onGames: () => void; onSettings: () => void; onAccount: () => void;
}) {
  return (
    <header className="sticky top-0 z-20 flex h-header shrink-0 items-center justify-between
      border-b border-line bg-[rgba(9,11,15,0.72)] px-shell backdrop-blur-xl">
      <button onClick={onHome} className="flex items-center gap-2.5 focus-ring rounded-sm2 -mx-1 px-1">
        <span className="grid h-6 w-6 place-items-center rounded-[7px] bg-accent text-accent-ink
          shadow-[0_0_16px_var(--accent-glow)]">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden>
            <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
          </svg>
        </span>
        <span className="font-display text-[1.15em] font-bold tracking-[0.16em]">
          LOAD<span className="text-accent">KIT</span>
        </span>
      </button>

      <div className="flex items-center gap-4">
        {updateStatus && <UpdateStatusLine status={updateStatus} />}
        {search && <SearchField value={search.value} onChange={search.onChange} />}
        <nav className="flex items-center gap-1">
          <NavButton label="Library" icon={GridIcon} active={route === 'library' || route === 'detail'} onPress={onHome} />
          <NavButton label="Games" icon={WrenchIcon} active={route === 'games' || route === 'recipe'} onPress={onGames} />
          <NavButton label="Settings" icon={GearIcon} active={route === 'settings'} onPress={onSettings} />
          <NavButton label="Account" icon={UserIcon} active={route === 'account' || route === 'login'} onPress={onAccount} />
        </nav>
      </div>
    </header>
  );
}
