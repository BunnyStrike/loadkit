import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { ReactNode } from 'react';
import type { UpdateStatus } from '@shared/types';
import { SearchField } from './SearchField';
import { UpdateStatusLine } from './UpdateStatusLine';
import { tabForRoute } from '../lib/tabs';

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
      {/* Always rendered, only recoloured. Rendering it conditionally made a tab ~12px wider
          the moment it was selected, which shoved every sibling — and the update status line —
          sideways on each tab change. */}
      <span data-nav-indicator aria-hidden
        className={`ml-1 h-1.5 w-1.5 rounded-full transition-colors
          ${active ? 'bg-accent shadow-[0_0_8px_var(--accent-glow)]' : 'bg-transparent'}`} />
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

const BookIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 0 4 22z" /><path d="M4 17.5A2.5 2.5 0 0 1 6.5 15H20" />
  </svg>
);
const CubeIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <path d="M12 2 21 7v10l-9 5-9-5V7z" /><path d="M3 7l9 5 9-5" /><path d="M12 12v10" />
  </svg>
);

// The real brand mark (brand/loadkit-mark.svg: hexagon + L monogram), inlined rather than
// imported as a file — electron.vite.config.ts's renderer plugins are just @vitejs/plugin-react
// + @tailwindcss/vite, no svgr/`?react` loader, so a bare `.svg` import would resolve to a URL
// string, not a component. Both shapes use `stroke`/`fill="currentColor"` (unchanged from the
// source asset) so the mark tints with whatever color the parent sets — here that's
// `text-accent-ink` on the badge below, which is itself a per-theme token paired with `--accent`
// (tokens.css), so the mark re-skins with every theme swap same as the rest of the chrome.
const BrandMark = (
  <svg viewBox="0 0 256 256" className="h-full w-full" fill="none" aria-hidden>
    <path d="M 44.9 164 L 44.9 68 L 128 20 L 211.1 68 L 211.1 164 L 128 212 Z"
      stroke="currentColor" strokeWidth="17" strokeLinejoin="round" />
    <polygon points="92,61 120,61 120,141 166,141 166,171 92,171"
      fill="currentColor" stroke="currentColor" strokeWidth="8" strokeLinejoin="round" />
  </svg>
);

export function TopBar({ route, search, updateStatus, onInstallStart, onHome, onGames, onGuides, onMinecraft, onSettings, onAccount }: {
  route: string;
  /** Omitted on every route that has nothing to search — a box that filters nothing is worse
   *  than no box, and on a controller it is one more thing to navigate past. */
  search?: { value: string; onChange: (v: string) => void };
  updateStatus?: UpdateStatus;
  /** Raised the instant the user presses Restart to update, so App can show the updating overlay. */
  onInstallStart?: (version: string) => void;
  onHome: () => void; onGames: () => void; onSettings: () => void; onAccount: () => void;
  onGuides: () => void;
  /** Omitted when the `minecraftTiles` flag is off, so the button does not exist rather than
   *  existing and failing — main has not registered the handlers in that case. */
  onMinecraft?: () => void;
}) {
  return (
    <header className="sticky top-0 z-20 flex h-header shrink-0 items-center justify-between
      border-b border-line bg-[rgba(9,11,15,0.72)] px-shell backdrop-blur-xl">
      <button onClick={onHome} className="flex items-center gap-2.5 focus-ring rounded-sm2 -mx-1 px-1">
        <span aria-label="Loadkit"
          // rounded-[0.467em], not rounded-[7px]: em (not rem) matches this span's inherited
          // font-size — #root's --font-base, nothing between here and #root overrides it — so
          // the radius reproduces today's 7px at --font-base:15px/--ui-scale:1 (7/15 = 0.4667,
          // rounds to 7.005px) and then tracks --font-base like the surrounding rem utilities.
          className="grid shrink-0 place-items-center rounded-[0.467em] bg-accent p-[0.14em] text-accent-ink
            shadow-[0_0_16px_var(--accent-glow)]"
          style={{ height: 'calc(var(--header-h) * 0.42)', width: 'calc(var(--header-h) * 0.42)' }}>
          {BrandMark}
        </span>
        <span className="font-display text-[1.15em] font-bold tracking-[0.16em]">
          LOAD<span className="text-accent">KIT</span>
        </span>
      </button>

      <div className="flex items-center gap-4">
        {updateStatus && <UpdateStatusLine status={updateStatus} onInstallStart={onInstallStart} />}
        {search && <SearchField value={search.value} onChange={search.onChange} />}
        <nav className="flex items-center gap-1">
          <NavButton label="Library" icon={GridIcon} active={tabForRoute(route) === 'library'} onPress={onHome} />
          <NavButton label="Games" icon={WrenchIcon} active={tabForRoute(route) === 'games'} onPress={onGames} />
          <NavButton label="Guides" icon={BookIcon} active={tabForRoute(route) === 'guides'} onPress={onGuides} />
          {onMinecraft && (
            <NavButton label="Minecraft" icon={CubeIcon} active={tabForRoute(route) === 'minecraft'} onPress={onMinecraft} />
          )}
          <NavButton label="Settings" icon={GearIcon} active={tabForRoute(route) === 'settings'} onPress={onSettings} />
          <NavButton label="Account" icon={UserIcon} active={tabForRoute(route) === 'account'} onPress={onAccount} />
        </nav>
      </div>
    </header>
  );
}
