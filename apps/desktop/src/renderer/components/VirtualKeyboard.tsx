import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';

const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function Key({ label, onPress, wide }: { label: string; onPress: () => void; wide?: boolean }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress} aria-label={label}
      className={`focus-ring m-1 grid h-11 place-items-center rounded-sm2 border border-line bg-surface
        font-display text-[0.95em] font-medium uppercase text-fg transition-colors hover:bg-surface-2
        ${wide ? 'px-4' : 'min-w-11'} ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

export function VirtualKeyboard({ value, onChange, onClose }: {
  value: string; onChange: (v: string) => void; onClose: () => void;
}) {
  const { ref, focusKey } = useFocusable({ trackChildren: true, isFocusBoundary: true });
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="rounded-tile border border-line bg-[rgba(8,9,12,0.9)] p-3 backdrop-blur-md">
        {ROWS.map((row) => (
          <div key={row} className="flex justify-center">
            {[...row].map((ch) => <Key key={ch} label={ch} onPress={() => onChange(value + ch)} />)}
          </div>
        ))}
        <div className="mt-1 flex justify-center">
          <Key label="Backspace" wide onPress={() => onChange(value.slice(0, -1))} />
          <Key label="Done" wide onPress={onClose} />
        </div>
      </div>
    </FocusProvider>
  );
}
