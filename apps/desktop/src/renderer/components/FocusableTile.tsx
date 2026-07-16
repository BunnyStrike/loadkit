import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { CoverArt } from './CoverArt';

export function FocusableTile({ entry, onSelect, onFocus }: {
  entry: AppEntry; onSelect: (e: AppEntry) => void; onFocus?: (e: AppEntry) => void;
}) {
  const { ref, focused } = useFocusable({
    onEnterPress: () => onSelect(entry),
    onFocus: () => onFocus?.(entry),
  });
  return (
    <button ref={ref} data-focusable="true" onClick={() => onSelect(entry)}
      className={`focus-ring rounded-lg bg-surface p-2 text-left ${focused ? 'is-focused' : ''}`}
      style={{ width: 'var(--tile)' }}>
      <CoverArt name={entry.name} src={entry.coverUrl} className="aspect-[2/3] w-full rounded" />
      <div className="mt-2 truncate">{entry.name}</div>
    </button>
  );
}
