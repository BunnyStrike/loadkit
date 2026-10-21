import { useEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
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

  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; }, [open]);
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
        <div role="listbox" aria-label={label}
          className="absolute left-0 top-full z-30 mt-1 flex min-w-full flex-col gap-1 rounded-sm2 border border-line-strong bg-s2 p-1 shadow-lg">
          {options.map((o) => (
            <FocusButton key={o.value} focusKey={optKey(o.value)} variant="ghost" selected={o.value === value}
              className="justify-start whitespace-nowrap data-[selected=true]:!border-accent data-[selected=true]:text-accent"
              onPress={() => { onChange(o.value); close(); }}>
              {o.label}
            </FocusButton>
          ))}
        </div>
      )}
    </div>
  );
}
