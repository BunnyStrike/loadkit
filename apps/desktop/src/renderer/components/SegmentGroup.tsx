import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { FocusButton } from './FocusButton';

/** The look of the chosen button in a row of choices (Games' Status filter uses it too). */
export const SELECTED = 'data-[selected=true]:!border-accent data-[selected=true]:text-accent';

/** A row of choices of which one is on, like the Status filter on Games: every choice is a FocusButton, so the D-pad walks the row and
 *  A picks. `keyPrefix` names the focus keys (`<prefix>::<value>`). */
export function SegmentGroup<T extends string>({ label, options, value, onChange, keyPrefix }: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  keyPrefix: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 rounded-sm2 border border-line bg-s1 p-1">
      {options.map((o) => {
        const key = `${keyPrefix}::${o.value}`;
        return (
          <FocusButton key={o.value} focusKey={key} variant={value === o.value ? 'secondary' : 'ghost'}
            selected={value === o.value} pressed={value === o.value} hoverFocus className={SELECTED}
            onPress={() => { onChange(o.value); setFocus(key); }}>{o.label}</FocusButton>
        );
      })}
    </div>
  );
}
