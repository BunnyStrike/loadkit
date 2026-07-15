import { useEffect } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';

function Action({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress?: () => void }) {
  const { ref, focused } = useFocusable({ focusable: !disabled, onEnterPress: onPress });
  return (
    <button ref={ref} disabled={disabled} onClick={onPress}
      className={`focus-ring rounded bg-primary px-4 py-2 disabled:opacity-40 ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

export function Detail({ entry, onBack }: { entry: AppEntry; onBack: () => void }) {
  const { ref, focusKey } = useFocusable({
    focusKey: 'detail-root', trackChildren: true, saveLastFocusedChild: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell flex gap-8">
        <div className="aspect-[2/3] w-64 shrink-0 rounded-lg bg-black/40" aria-hidden />
        <div>
          <h1 className="text-3xl font-bold">{entry.name}</h1>
          <p className="mt-1 opacity-70">{entry.category}{entry.subCategory ? ` · ${entry.subCategory}` : ''}</p>
          <p className="mt-4 max-w-prose opacity-80">Launchable shortcut. Install and Add-to-Steam arrive in later slices.</p>
          <div className="mt-6 flex gap-3">
            <Action label="Add to Steam" disabled />
            <Action label="Install" disabled />
            <Action label="Back" onPress={onBack} />
          </div>
        </div>
      </div>
    </FocusProvider>
  );
}
