import { useEffect, useRef, useState, type ReactNode } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';
import { FocusButton } from './FocusButton';

/** A select that works with a D-pad: the trigger shows `label: current`; Enter opens an inline
 *  list of focusable options, Enter picks and closes, Back/Escape closes. Focus always comes back
 *  to the trigger. */
export function FilterSelect<T extends string>({ label, value, options, onChange, focusKey }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; focusKey: string;
}) {
  const [open, setOpen] = useState(false);
  const optKey = (v: string) => `${focusKey}::opt::${v}`;
  const current = options.find((o) => o.value === value);

  useEffect(() => { if (open) setFocus(optKey(value)); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
      setFocus(focusKey);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, focusKey]);

  const close = () => { setOpen(false); setFocus(focusKey); };

  return (
    <div className="relative">
      <FocusButton focusKey={focusKey} variant="secondary" expanded={open} hoverFocus
        onPress={() => (open ? close() : setOpen(true))}>
        <span className="text-muted">{label}</span>&nbsp;{current?.label ?? value} ▾
      </FocusButton>
      {open && (
        <OptionList label={label} listKey={`${focusKey}::list`} onLeave={() => setOpen(false)}>
          {options.map((o) => (
            <FocusButton key={o.value} focusKey={optKey(o.value)} variant="ghost" selected={o.value === value}
              className="justify-start whitespace-nowrap data-[selected=true]:!border-accent data-[selected=true]:text-accent"
              onPress={() => { onChange(o.value); close(); }}>
              {o.label}
            </FocusButton>
          ))}
        </OptionList>
      )}
    </div>
  );
}

/** The open list is its own focus container so it can notice focus leaving it (D-pad left/right
 *  out of the list) and close, instead of staying open with nothing focused inside. */
function OptionList({ label, listKey, onLeave, children }: {
  label: string; listKey: string; onLeave: () => void; children: ReactNode;
}) {
  const { ref, focusKey, hasFocusedChild } = useFocusable({ focusKey: listKey, trackChildren: true });
  const hadFocus = useRef(false);
  useEffect(() => {
    if (hasFocusedChild) hadFocus.current = true;
    else if (hadFocus.current) onLeave();
  }, [hasFocusedChild, onLeave]);
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} role="listbox" aria-label={label}
        className="absolute left-0 top-full z-30 mt-1 flex min-w-full flex-col gap-1 rounded-sm2 border border-line-strong bg-s2 p-1 shadow-lg">
        {children}
      </div>
    </FocusProvider>
  );
}
