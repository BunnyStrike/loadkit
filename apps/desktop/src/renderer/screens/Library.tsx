import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry, InputModality } from '@shared/types';
import { Grid } from '../components/Grid';
import { VirtualKeyboard } from '../components/VirtualKeyboard';
import { FocusProvider } from '../lib/FocusProvider';
import { modalityAtom } from '../input/inputMode';

const GRID_FOCUS_KEY = 'library-grid';

function SearchField({ value, onChange, modality, onOpenOsk }: {
  value: string; onChange: (v: string) => void; modality: InputModality; onOpenOsk: () => void;
}) {
  // Norigin-focused (arrow/gamepad nav landing here) or Enter-pressed on it opens the OSK,
  // but only in gamepad modality — mouse/keyboard users type into the input directly.
  const openIfGamepad = useCallback(() => { if (modality === 'gamepad') onOpenOsk(); }, [modality, onOpenOsk]);
  const { ref, focused } = useFocusable({
    focusKey: 'library-search', onEnterPress: openIfGamepad, onFocus: openIfGamepad,
  });
  return (
    <input ref={ref} data-searchfield="true"
      className={`focus-ring mb-4 w-full max-w-md rounded bg-surface px-3 py-2 ${focused ? 'is-focused' : ''}`}
      placeholder="Search" value={value} onChange={(e) => onChange(e.target.value)}
      onFocus={openIfGamepad} />
  );
}

export function Library({ entries, onOpen }: { entries: AppEntry[]; onOpen: (e: AppEntry) => void }) {
  const [query, setQuery] = useState('');
  const [osk, setOsk] = useState(false);
  const modality = useAtomValue(modalityAtom);
  const filtered = useMemo(
    () => entries.filter((e) => e.name.toLowerCase().includes(query.toLowerCase())),
    [entries, query]);

  const { ref, focusKey } = useFocusable({
    focusKey: 'library-root', trackChildren: true, saveLastFocusedChild: true,
  });

  // Auto-focus a tile once on initial catalog load / whenever Library is (re)mounted (screen
  // shown) — NOT on every keystroke, so retyping a search query doesn't yank focus back
  // mid-typing. Focuses the grid (delegates to its first tile) rather than the root (which would
  // delegate to the search field) so initial focus + arrow nav land on a tile as expected; arrow
  // nav still reaches the search field by navigating up out of the grid.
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
      <div ref={ref} className="app-shell">
        <h1 className="mb-4 text-2xl font-bold">Library</h1>
        <SearchField value={query} onChange={setQuery} modality={modality} onOpenOsk={() => setOsk(true)} />
        {osk && (
          <div className="mb-4"><VirtualKeyboard value={query} onChange={setQuery} onClose={() => setOsk(false)} /></div>
        )}
        {filtered.length === 0
          ? <p className="opacity-60">No results.</p>
          : <Grid focusKey={GRID_FOCUS_KEY} entries={filtered} onSelect={onOpen} />}
      </div>
    </FocusProvider>
  );
}
