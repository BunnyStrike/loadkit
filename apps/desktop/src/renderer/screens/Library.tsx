import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry, InputModality } from '@shared/types';
import { Grid } from '../components/Grid';
import { VirtualKeyboard } from '../components/VirtualKeyboard';
import { FocusProvider } from '../lib/FocusProvider';
import { modalityAtom } from '../input/inputMode';

const GRID_FOCUS_KEY = 'library-grid';
const SEARCH_FOCUS_KEY = 'library-search';

function SearchField({ value, onChange, modality, onOpenOsk }: {
  value: string; onChange: (v: string) => void; modality: InputModality; onOpenOsk: () => void;
}) {
  // Norigin-focused (arrow/gamepad nav landing here) or Enter-pressed on it opens the OSK,
  // but only in gamepad modality — mouse/keyboard users type into the input directly.
  const openIfGamepad = useCallback(() => { if (modality === 'gamepad') onOpenOsk(); }, [modality, onOpenOsk]);
  const { ref, focused } = useFocusable({
    focusKey: SEARCH_FOCUS_KEY, onEnterPress: openIfGamepad, onFocus: openIfGamepad,
  });
  return (
    <div className={`focus-ring flex w-full max-w-xs items-center gap-2.5 rounded-sm2 border border-line
      bg-[rgba(20,23,30,0.8)] px-3.5 py-2.5 transition-colors ${focused ? 'is-focused' : 'focus-within:border-line-strong'}`}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        className="shrink-0 text-muted-2" aria-hidden>
        <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
      </svg>
      <input ref={ref} data-searchfield="true"
        className="w-full bg-transparent text-[0.9em] outline-none placeholder:text-muted-2"
        placeholder="Search" value={value} onChange={(e) => onChange(e.target.value)}
        onFocus={openIfGamepad} />
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid gap-[var(--gap)]" style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
      {Array.from({ length: 10 }).map((_, i) => (
        <div key={i} className="skeleton aspect-[2/3] rounded-tile border border-line" style={{ width: 'var(--tile)' }} />
      ))}
    </div>
  );
}

export function Library({ entries, loading, onOpen, favorites }: {
  entries: AppEntry[]; loading?: boolean; onOpen: (e: AppEntry) => void; favorites?: string[];
}) {
  const [query, setQuery] = useState('');
  const [osk, setOsk] = useState(false);
  const modality = useAtomValue(modalityAtom);
  const filtered = useMemo(
    () => entries.filter((e) => e.name.toLowerCase().includes(query.toLowerCase())),
    [entries, query]);
  const favSet = useMemo(() => new Set(favorites ?? []), [favorites]);
  const favoriteEntries = useMemo(() => entries.filter((e) => favSet.has(e.id)), [entries, favSet]);

  // Group by category (first-appearance order) for the browse view.
  const groups = useMemo(() => {
    const order: string[] = [];
    const map = new Map<string, AppEntry[]>();
    for (const e of entries) {
      if (!map.has(e.category)) { map.set(e.category, []); order.push(e.category); }
      map.get(e.category)!.push(e);
    }
    return order.map((cat) => ({ cat, items: map.get(cat)! }));
  }, [entries]);

  const { ref, focusKey } = useFocusable({
    focusKey: 'library-root', trackChildren: true, saveLastFocusedChild: true,
  });

  // Unconditional focus on mount, matching every other screen (Detail.tsx, Settings.tsx,
  // RecipeView.tsx, Games.tsx) — without this, an empty catalog at mount (0 published apps is
  // a real, observed state) left NOTHING focused: Norigin then has no origin to navigate from
  // and arrow/D-pad presses silently no-op. We were previously relying on Norigin's "nothing
  // focused" fallback picking a candidate anyway — that was undefined behaviour and stopped
  // happening under Chromium 150 (Electron 43), which is exactly how this shipped unnavigable.
  //
  // This used to target the ROOT (trackChildren delegating down to the first focusable
  // descendant). Measured on real hardware via CDP with an empty catalog: focus landed on the
  // root — an empty `<div>` — and stayed there; every arrow press no-opped. A container only
  // delegates focus if it already has a registered focusable child at the moment setFocus
  // resolves, so it's not a substitute for targeting a real element. Focus a leaf the user can
  // act on directly instead: the search field is unconditionally rendered regardless of catalog
  // size, so it's always a safe target.
  useEffect(() => { setFocus(SEARCH_FOCUS_KEY); }, []);

  // Auto-focus a tile once on initial catalog load / whenever Library is (re)mounted (screen
  // shown) — NOT on every keystroke, so retyping a search query doesn't yank focus back
  // mid-typing. Focuses the grid directly (delegates to its first tile — safe because the grid
  // only exists once entries.length > 0, i.e. exactly when this effect fires, so the child it
  // delegates to is guaranteed to be there) so initial focus + arrow nav land on a tile as
  // expected; arrow nav still reaches the search field by navigating up out of the grid. If the
  // catalog is (still) empty this effect never fires — the unconditional search-focus effect
  // above is what keeps the screen navigable in that case, so mounting empty and populating
  // later never ends with nothing focused: the search field holds focus until entries arrive,
  // then this effect moves it to the grid exactly once.
  const didAutoFocusRef = useRef(false);
  useEffect(() => {
    if (entries.length > 0 && !didAutoFocusRef.current) {
      didAutoFocusRef.current = true;
      setFocus(GRID_FOCUS_KEY);
    }
  }, [entries]);

  // Escape closes the OSK while it's open. App.tsx's global Escape handler only acts on the
  // detail/settings routes, so this doesn't conflict while on the library route.
  useEffect(() => {
    if (!osk) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setOsk(false); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [osk]);

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell screen-in px-shell pt-7">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Library</h1>
            <p className="mt-2 text-[0.85em] text-muted">
              {loading ? 'Loading your library…' : `${entries.length} ${entries.length === 1 ? 'app' : 'apps & shortcuts'} ready to launch`}
            </p>
          </div>
          <SearchField value={query} onChange={setQuery} modality={modality} onOpenOsk={() => setOsk(true)} />
        </div>

        {osk && (
          <div className="mb-6 max-w-md"><VirtualKeyboard value={query} onChange={setQuery} onClose={() => setOsk(false)} /></div>
        )}

        {favoriteEntries.length > 0 && (
          <section data-testid="my-library" className="mb-6">
            <h2 className="mb-3 font-display text-[0.82em] font-semibold uppercase tracking-wider text-muted">My Library</h2>
            <Grid entries={favoriteEntries} onSelect={onOpen} focusKey="my-library-grid" renderFavorited={(e) => favSet.has(e.id)} />
          </section>
        )}

        {loading ? (
          <SkeletonGrid />
        ) : query ? (
          filtered.length === 0 ? (
            <div className="rounded-tile border border-line bg-surface/40 px-6 py-14 text-center">
              <p className="font-display text-[1.05em] text-fg">No results.</p>
              <p className="mt-1 text-[0.85em] text-muted">Nothing matches &ldquo;{query}&rdquo;.</p>
            </div>
          ) : (
            <Grid focusKey={GRID_FOCUS_KEY} entries={filtered} onSelect={onOpen} renderFavorited={(e) => favSet.has(e.id)} />
          )
        ) : (
          groups.map((g, i) => (
            <section key={g.cat} className="mb-10">
              <div className="mb-3.5 flex items-center gap-3">
                <h2 className="font-display text-[1em] font-semibold uppercase tracking-[0.14em] text-fg">{g.cat}</h2>
                <span className="rounded-full bg-surface px-2 py-0.5 text-[0.68em] text-muted-2">{g.items.length}</span>
                <span className="h-px flex-1 bg-line" />
              </div>
              <Grid focusKey={i === 0 ? GRID_FOCUS_KEY : `grid-${g.cat}`} entries={g.items} onSelect={onOpen} renderFavorited={(e) => favSet.has(e.id)} />
            </section>
          ))
        )}
      </div>
    </FocusProvider>
  );
}
