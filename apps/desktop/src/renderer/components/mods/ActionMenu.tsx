import { useLayoutEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { FocusButton } from '../FocusButton';

export interface ActionMenuItem {
  id: string;
  label: string;
  onSelect(): void;
  danger?: boolean;
  disabled?: boolean;
}

/**
 * The ••• button and the actions behind it. Opening it puts the controller on the first action; choosing one closes the menu and runs it.
 * Everything in it is a FocusButton, so the D-pad and A reach it like any other row of buttons (a floating menu would not be reachable
 * by D-pad). The actions are drawn in place, after the button, in the same wrapping row.
 */
export function ActionMenu({ focusKey, items }: { focusKey: string; items: ActionMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const itemKey = (id: string) => `${focusKey}::item::${id}`;
  // Hand-offs of the controller are timers; they die with the menu, so a page that has already gone is never handed the controller.
  const live = useRef(true);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const focusLater = (key: string) => {
    const timer = setTimeout(() => { timers.current.delete(timer); if (live.current) setFocus(key); }, 0);
    timers.current.add(timer);
  };
  // A layout effect: its cleanup runs the moment the page is gone, before anything else the button had going on.
  useLayoutEffect(() => {
    live.current = true;
    const pending = timers.current;
    return () => { live.current = false; pending.forEach(clearTimeout); pending.clear(); };
  }, []);
  const empty = items.length === 0;
  const close = () => { setOpen(false); focusLater(focusKey); };
  // Every action went away while the menu was open (the mod was removed): it closes, so it is not open when the actions come back. The
  // button goes too; whoever changed the actions hands the controller on.
  if (empty && open) setOpen(false);
  if (empty) return null;
  return (
    <>
      <FocusButton focusKey={focusKey} variant="secondary" ariaLabel="More actions" expanded={open} scrollOnFocus hoverFocus
        onPress={() => {
          if (open) { close(); return; }
          setOpen(true);
          focusLater(itemKey(items[0].id));
        }}>
        •••
      </FocusButton>
      {open && (
        <div role="group" aria-label="More actions" className="flex basis-full flex-wrap gap-2 rounded-sm2 border border-line p-2">
          {items.map((item) => (
            <FocusButton key={item.id} focusKey={itemKey(item.id)} variant={item.danger ? 'danger' : 'secondary'} ariaDisabled={item.disabled}
              onPress={() => { if (item.disabled) return; close(); item.onSelect(); }}>
              {item.label}
            </FocusButton>
          ))}
        </div>
      )}
    </>
  );
}
