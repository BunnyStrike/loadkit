import type { ComponentType, ReactNode } from 'react';
import { FocusContext, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusableTile } from './FocusableTile';

// The workspace hoists a phantom @types/react@19 for packages (like this one)
// that don't declare their own @types/react, while this app pins @types/react@18.
// That makes `Context<string>` a structurally different type from this file's
// perspective, so tsc rejects `<FocusContext.Provider>` JSX directly (TS2786).
// Re-typing the same runtime component sidesteps the mismatch without changing behavior.
const FocusContextProvider = FocusContext.Provider as unknown as ComponentType<{
  value: string;
  children: ReactNode;
}>;

export function Grid({ entries, onSelect, onFocusEntry }: {
  entries: AppEntry[]; onSelect: (e: AppEntry) => void; onFocusEntry?: (e: AppEntry) => void;
}) {
  const { ref, focusKey } = useFocusable({ trackChildren: true, saveLastFocusedChild: true });
  return (
    <FocusContextProvider value={focusKey}>
      <div ref={ref} className="grid gap-[var(--gap)]"
        style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
        {entries.map((e) => (
          <FocusableTile key={e.id} entry={e} onSelect={onSelect} onFocus={onFocusEntry} />
        ))}
      </div>
    </FocusContextProvider>
  );
}
