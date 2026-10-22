import { useEffect, useRef } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';
import { FocusButton } from './FocusButton';

const SHEET_KEY = 'diagnostics-sheet';
const TEXT_KEY = 'diagnostics-sheet::text';
const CLOSE_KEY = 'diagnostics-sheet::close';

/** The diagnostics report as readable text, for when the clipboard is not available (Game Mode
 *  has no keyboard to paste from anyway). Up/Down scroll the text; Back or Close dismisses.
 *  The caller returns focus to its trigger. */
export function DiagnosticsSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const { ref, focusKey } = useFocusable({ focusKey: SHEET_KEY, isFocusBoundary: true, trackChildren: true });
  const preRef = useRef<HTMLPreElement | null>(null);
  const { ref: textRef, focused: textFocused } = useFocusable({
    focusKey: TEXT_KEY,
    onArrowPress: (direction) => {
      const el = preRef.current;
      if (!el || (direction !== 'up' && direction !== 'down')) return true;
      const canScroll = direction === 'up' ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      if (!canScroll) return true;
      el.scrollBy?.({ top: (direction === 'up' ? -1 : 1) * el.clientHeight * 0.8 });
      return false;
    },
  });
  useEffect(() => { setFocus(TEXT_KEY); }, []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);
  return (
    <FocusProvider value={focusKey}>
      <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-[rgba(6,7,9,0.74)] p-4 backdrop-blur-sm">
        <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="diagnostics-sheet-title"
          className="flex w-full max-w-[44rem] flex-col gap-4 rounded-[1.25rem] border border-line-strong bg-s2 p-7 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.9)]">
          <h2 id="diagnostics-sheet-title" className="font-display text-[1.5em] font-bold leading-none text-fg">Diagnostics report</h2>
          <p className="text-[0.85em] text-muted">Loadkit could not copy this automatically. Read it out or photograph it for support.</p>
          <div ref={textRef} data-focusable="true" data-focus-key={TEXT_KEY}
            className={`focus-ring rounded-sm2 ${textFocused ? 'is-focused' : ''}`}>
            <pre ref={preRef} data-testid="diagnostics-text" className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-sm2 bg-surface p-3 font-mono text-[0.72em] text-fg">{text}</pre>
          </div>
          <div><FocusButton focusKey={CLOSE_KEY} testId="diagnostics-close" variant="ghost" onPress={onClose}>Close</FocusButton></div>
        </div>
      </div>
    </FocusProvider>
  );
}
