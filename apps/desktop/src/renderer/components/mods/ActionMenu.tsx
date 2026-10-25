import { useState } from 'react';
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
  if (items.length === 0) return null;
  const close = () => { setOpen(false); setTimeout(() => setFocus(focusKey), 0); };
  return (
    <>
      <FocusButton focusKey={focusKey} variant="secondary" ariaLabel="More actions" expanded={open} scrollOnFocus hoverFocus
        onPress={() => {
          if (open) { close(); return; }
          setOpen(true);
          setTimeout(() => setFocus(itemKey(items[0].id)), 0);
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
