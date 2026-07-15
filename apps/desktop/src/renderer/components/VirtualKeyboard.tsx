import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';

const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function Key({ label, onPress }: { label: string; onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress} aria-label={label}
      className={`focus-ring m-1 min-w-10 rounded bg-surface px-3 py-2 ${focused ? 'is-focused' : ''}`}>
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
      <div ref={ref} className="rounded-lg bg-black/60 p-3">
        {ROWS.map((row) => (
          <div key={row} className="flex justify-center">
            {[...row].map((ch) => <Key key={ch} label={ch} onPress={() => onChange(value + ch)} />)}
          </div>
        ))}
        <div className="flex justify-center">
          <Key label="Backspace" onPress={() => onChange(value.slice(0, -1))} />
          <Key label="Done" onPress={onClose} />
        </div>
      </div>
    </FocusProvider>
  );
}
