import { useEffect } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';
import { FocusButton } from './FocusButton';

export type StoreAction = { id: string; label: string; onPress(): void; danger?: boolean; detail?: string };

/** The "⋯" details sheet for one store: the long explanations and every secondary action.
 *  Focus is bounded to the sheet; Escape (Back) closes it. The caller returns focus to its trigger. */
export function StoreActionsSheet({ label, baseKey, notes = [], actions, onClose }: {
  label: string; baseKey: string; notes?: string[]; actions: StoreAction[]; onClose: () => void;
}) {
  const sheetKey = `${baseKey}::sheet`;
  const closeKey = `${baseKey}::close`;
  const actionKey = (id: string) => `${baseKey}::action::${id}`;
  const { ref, focusKey } = useFocusable({ focusKey: sheetKey, isFocusBoundary: true, trackChildren: true });
  useEffect(() => { setFocus(actions[0] ? actionKey(actions[0].id) : closeKey); }, []); // eslint-disable-line react-hooks/exhaustive-deps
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
  const titleId = `${baseKey}-sheet-title`;
  return (
    <FocusProvider value={focusKey}>
      <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-[rgba(6,7,9,0.74)] p-4 backdrop-blur-sm">
        <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}
          className="flex w-full max-w-[34rem] flex-col gap-5 rounded-[1.25rem] border border-line-strong bg-s2 p-7 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.9)]">
          <h2 id={titleId} className="font-display text-[1.5em] font-bold leading-none text-fg">{label}</h2>
          {notes.map((note) => <p key={note} className="text-[0.88em] text-muted">{note}</p>)}
          <ul className="flex flex-col gap-4">
            {actions.map((a) => (
              <li key={a.id} className="flex flex-col items-start gap-1.5">
                <FocusButton focusKey={actionKey(a.id)} testId={`${baseKey}-action-${a.id}`} variant={a.danger ? 'danger' : 'secondary'}
                  onPress={a.onPress}>{a.label}</FocusButton>
                {a.detail ? <p className="text-[0.8em] text-muted">{a.detail}</p> : null}
              </li>
            ))}
          </ul>
          <div><FocusButton focusKey={closeKey} variant="ghost" onPress={onClose}>Close</FocusButton></div>
        </div>
      </div>
    </FocusProvider>
  );
}
