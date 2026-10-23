import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { ReactNode } from 'react';
import { useAtomValue } from 'jotai';
import type { DeveloperStatus, GlyphFamily, UpdateStatus } from '@shared/types';
import { LIBRARY_SEARCH_FOCUS_KEY, TOPBAR_SEARCH_FOCUS_KEY, TOPBAR_SETTINGS_FOCUS_KEY, TOPBAR_DOWNLOADS_FOCUS_KEY } from '../lib/focusKeys';
import { displayModeAtom } from '../input/inputMode';
import { FACE_LABELS } from '../input/glyphs';
import { SearchField } from './SearchField';
import { UpdateStatusLine } from './UpdateStatusLine';
import { DeveloperBadge } from './DeveloperBadge';
import { tabForRoute } from '../lib/tabs';

function NavButton({ label, active, pill, onPress }: {
  label: string; active?: boolean; pill?: boolean; onPress: () => void;
}) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button
      ref={ref}
      onClick={onPress}
      className={`focus-ring group flex items-center gap-2 font-display text-[0.8em]
        font-medium uppercase tracking-wider transition-colors
        ${pill
          ? `rounded-full px-4 py-2 ${active ? 'bg-fg text-bg' : 'text-muted hover:text-fg'}`
          : `rounded-sm2 px-3.5 py-2 ${active ? 'text-accent' : 'text-muted hover:text-fg'}`}
        ${focused ? 'is-focused' : ''}`}
    >
      <span>{label}</span>
      {/* Always rendered, only recoloured. Rendering it conditionally made a tab ~12px wider
          the moment it was selected, which shoved every sibling — and the update status line —
          sideways on each tab change. */}
      <span data-nav-indicator aria-hidden
        className={`ml-1 h-1.5 w-1.5 rounded-full transition-colors
          ${pill ? 'hidden' : active ? 'bg-accent shadow-[0_0_8px_var(--accent-glow)]' : 'bg-transparent'}`} />
    </button>
  );
}

/** Icon-only button; the accessible name is the aria-label. Each instance owns its focus key and
 *  exists only while rendered, so no node-less Norigin registration can occur. */
function IconButton({ label, focusKey, icon, active, dot, onPress }: {
  label: string; focusKey: string; icon: ReactNode; active?: boolean; dot?: boolean; onPress: () => void;
}) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress} aria-label={label}
      className={`focus-ring relative grid place-items-center rounded-sm2 p-2 transition-colors
        ${active ? 'text-accent' : 'text-muted hover:text-fg'}
        ${focused ? 'is-focused' : ''}`}>
      {icon}
      {dot && (
        <span data-testid="active-dot" aria-hidden
          className="absolute right-1 top-1 h-[0.5em] w-[0.5em] rounded-full bg-info shadow-[0_0_8px_var(--info)]" />
      )}
    </button>
  );
}

function AccountButton({ account, compact, active, onPress }: {
  account: { signedIn: boolean; initial: string | null }; compact: boolean; active: boolean; onPress: () => void;
}) {
  const { ref, focused } = useFocusable({ focusKey: 'topbar::account', onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring flex items-center gap-2 rounded-sm2 px-2 py-1.5 font-display text-[0.8em] font-medium
        uppercase tracking-wider transition-colors ${active ? 'text-accent' : 'text-muted hover:text-fg'}
        ${focused ? 'is-focused' : ''}`}>
      {account.signedIn ? (
        <>
          <span aria-hidden className="grid h-6 w-6 place-items-center rounded-full bg-accent text-[0.85em] font-bold text-accent-ink">
            {account.initial}
          </span>
          <span className={compact ? 'sr-only' : ''}>Account</span>
        </>
      ) : (
        <>{UserIcon}<span>Sign in</span></>
      )}
    </button>
  );
}

const GearIcon = (
  <svg width="1.15em" height="1.15em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);
const DownloadIcon = (
  <svg width="1.15em" height="1.15em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" />
  </svg>
);
const UserIcon = (
  <svg width="1.15em" height="1.15em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="12" cy="8" r="4" /><path d="M4 21v-1a6 6 0 0 1 12 0v1" />
  </svg>
);

const SearchIcon = (
  <svg width="1.15em" height="1.15em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
  </svg>
);

// The real brand mark (brand/loadkit-mark.svg: hexagon + L monogram), inlined rather than
// imported as a file — electron.vite.config.ts's renderer plugins are just @vitejs/plugin-react
// + @tailwindcss/vite, no svgr/`?react` loader, so a bare `.svg` import would resolve to a URL
// string, not a component. Both shapes use `stroke`/`fill="currentColor"` (unchanged from the
// source asset) so the mark tints with whatever color the parent sets — here that's
// `text-accent-ink` on the badge below, which is itself a palette token paired with `--accent`
// (tokens.css), so the mark re-skins with the palette same as the rest of the chrome.
const BrandMark = (
  <svg viewBox="0 0 256 256" className="h-full w-full" fill="none" aria-hidden>
    <path d="M 44.9 164 L 44.9 68 L 128 20 L 211.1 68 L 211.1 164 L 128 212 Z"
      stroke="currentColor" strokeWidth="17" strokeLinejoin="round" />
    <polygon points="92,61 120,61 120,141 166,141 166,171 92,171"
      fill="currentColor" stroke="currentColor" strokeWidth="8" strokeLinejoin="round" />
  </svg>
);

export function TopBar({ route, search, updateStatus, onInstallStart, onHome, onGames, onApps, onGuides, onMinecraft, onSettings, onAccount, onDownloads, downloadsActive, account, family, developerBadge }: {
  route: string;
  /** Omitted on every route that has nothing to search — a box that filters nothing is worse
   *  than no box, and on a controller it is one more thing to navigate past. */
  search?: { value: string; onChange: (v: string) => void; open: boolean; onOpenChange: (open: boolean) => void };
  updateStatus?: UpdateStatus;
  /** Raised the instant the user presses Restart to update, so App can show the updating overlay. */
  onInstallStart?: (version: string) => void;
  onHome: () => void; onGames: () => void; onApps: () => void; onSettings: () => void; onAccount: () => void;
  onGuides: () => void;
  /** Opens the Downloads & activity page; the button is omitted without it. */
  onDownloads?: () => void;
  /** Something is downloading or installing: the Downloads button wears a dot. */
  downloadsActive?: boolean;
  account: { signedIn: boolean; initial: string | null };
  /** Glyph family for the handheld bumper hints. */
  family?: GlyphFamily;
  /** Omitted when the `minecraftTiles` flag is off, so the button does not exist rather than
   *  existing and failing — main has not registered the handlers in that case. */
  onMinecraft?: () => void;
  /** Linux developer mode: shows "Developer access on" while access or DevTools is live. Omitted elsewhere. */
  developerBadge?: { status: DeveloperStatus; onPress: () => void };
}) {
  const mode = useAtomValue(displayModeAtom);
  const handheld = mode === 'handheld' || mode === 'tv';
  const labels = FACE_LABELS[family ?? 'generic'];
  const searchShown = !!search && (search.open || search.value !== '');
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
        {developerBadge && <DeveloperBadge status={developerBadge.status} onPress={developerBadge.onPress} />}
        {updateStatus && <UpdateStatusLine status={updateStatus} onInstallStart={onInstallStart} />}
        {search && searchShown && (
          <SearchField value={search.value} onChange={search.onChange} autoFocus={search.open}
            onClose={() => {
              search.onOpenChange(false);
              // The magnifier mounts next render; Norigin re-focuses a preset key on register.
              // Handheld/tv has no magnifier, so leave Norigin's own recovery to pick a target.
              if (!handheld) setFocus(TOPBAR_SEARCH_FOCUS_KEY);
            }} />
        )}
        {search && !searchShown && !handheld && (
          <IconButton label="Search" focusKey={TOPBAR_SEARCH_FOCUS_KEY} icon={SearchIcon}
            onPress={() => { search.onOpenChange(true); setFocus(LIBRARY_SEARCH_FOCUS_KEY); }} />
        )}
        <nav className="flex items-center gap-1">
          {handheld && <kbd aria-hidden className="rounded-sm2 border border-line px-1.5 text-[0.7em] text-muted">{labels.bumperL}</kbd>}
          <NavButton label="Home" pill={handheld} active={tabForRoute(route) === 'library'} onPress={onHome} />
          <NavButton label="Games" pill={handheld} active={tabForRoute(route) === 'games'} onPress={onGames} />
          <NavButton label="Apps" pill={handheld} active={tabForRoute(route) === 'apps'} onPress={onApps} />
          <NavButton label="Guides" pill={handheld} active={tabForRoute(route) === 'guides'} onPress={onGuides} />
          {onMinecraft && (
            <NavButton label="Minecraft" pill={handheld} active={tabForRoute(route) === 'minecraft'} onPress={onMinecraft} />
          )}
          {handheld && <kbd aria-hidden className="rounded-sm2 border border-line px-1.5 text-[0.7em] text-muted">{labels.bumperR}</kbd>}
        </nav>
        {onDownloads && (
          <IconButton label="Downloads" focusKey={TOPBAR_DOWNLOADS_FOCUS_KEY} icon={DownloadIcon}
            active={tabForRoute(route) === 'downloads'} dot={downloadsActive} onPress={onDownloads} />
        )}
        <IconButton label="Settings" focusKey={TOPBAR_SETTINGS_FOCUS_KEY} icon={GearIcon}
          active={tabForRoute(route) === 'settings'} onPress={onSettings} />
        <AccountButton account={account} compact={handheld} active={tabForRoute(route) === 'account'} onPress={onAccount} />
      </div>
    </header>
  );
}
