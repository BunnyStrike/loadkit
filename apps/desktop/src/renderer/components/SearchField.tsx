import { useStore } from 'jotai';
import { modalityAtom } from '../input/inputMode';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { LIBRARY_SEARCH_FOCUS_KEY } from '../lib/focusKeys';

/**
 * The library search box. Lives in the TopBar, Steam-style — deliberately NOT in the page body
 * above the grid, where it sat directly between the top nav and the first tile and captured
 * every downward D-pad press before the user ever reached their games.
 *
 * It does NOT open Loadkit's own on-screen keyboard. SteamOS already provides one (Steam + X in
 * Game Mode) for whatever text field has focus, and ours rendered *between* the field and the
 * grid, so landing here on a controller left no way down at all. `VirtualKeyboard` is still in
 * the tree and still used by the sign-in screen, where there is no game grid to get trapped
 * above and text entry is unavoidable.
 */
export function SearchField({ value, onChange, onClose, autoFocus }: {
  value: string; onChange: (v: string) => void;
  /** Focus the input on mount — set when the user just opened the search, not when it merely
   *  re-renders because it still holds text. */
  autoFocus?: boolean;
  /** Escape on an empty field collapses the search (Back should close it before leaving the screen). */
  onClose?: () => void;
}) {
  const store = useStore();
  const { ref, focused } = useFocusable({
    focusKey: LIBRARY_SEARCH_FOCUS_KEY,
    onFocus: () => { if (store.get(modalityAtom) === 'keyboard') ref.current?.focus({ preventScroll: true }); },
  });
  return (
    <div className={`focus-ring flex w-52 items-center gap-2 rounded-sm2 border border-line
      bg-[rgba(20,23,30,0.8)] px-3 py-1.5 transition-colors
      ${focused ? 'is-focused' : 'focus-within:border-line-strong'}`}>
      <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        className="shrink-0 text-muted-2" aria-hidden>
        <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
      </svg>
      <input ref={ref} data-searchfield="true"
        className="w-full bg-transparent text-[0.8em] outline-hidden placeholder:text-muted-2"
        placeholder="Search" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value === '' && onClose) { e.stopPropagation(); onClose(); }
        }} />
    </div>
  );
}
