import { useEffect, useMemo, useState } from 'react';
import { doesFocusableExist, getCurrentFocusKey, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { ModView } from '@shared/mods';
import type { ModBase } from '@shared/mod-entry';
import { mainView } from '../../lib/modActions';
import { SegmentGroup } from '../SegmentGroup';
import { ModRow } from './ModRow';

type Show = 'all' | 'installed' | 'library' | 'available';
const SHOW_OPTIONS: { value: Show; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'installed', label: 'Installed' }, { value: 'library', label: 'In my library' }, { value: 'available', label: 'Available' },
];

/** The views of each mod together, in the order the mods first appear. */
function byMod(views: ModView[]): ModView[][] {
  const groups = new Map<string, ModView[]>();
  for (const view of views) groups.set(view.modId, [...(groups.get(view.modId) ?? []), view]);
  return [...groups.values()];
}

/**
 * Half-Life's Mods tab: every catalogued mod as a row, and a segment that filters them (All, Installed, In my library, Available).
 * `refresh` reads the mods again after a row changes something; `onLibraryChanged` reads the library again after "Add to library".
 */
export function ModsTab({ mods, libraryMods, baseArt, onOpenMod, refresh, onLibraryChanged }: {
  mods: ModView[];
  libraryMods: string[];
  /** Half-Life's art, for covers of mods that have none of their own yet. */
  baseArt: ModBase['art'];
  onOpenMod(modId: string): void;
  refresh(): Promise<ModView[]>;
  onLibraryChanged(): void | Promise<unknown>;
}) {
  const [show, setShow] = useState<Show>('all');
  const groups = useMemo(() => byMod(mods), [mods]);
  const inLibrary = useMemo(() => new Set(libraryMods), [libraryMods]);
  const rows = groups.filter((views) => {
    const installed = mainView(views)?.status === 'installed';
    switch (show) {
      case 'all': return true;
      case 'installed': return installed;
      case 'library': return inLibrary.has(views[0].modId);
      case 'available': return !installed;
    }
  });
  // A row can leave the list under the controller (removing a mod while Installed is chosen): the segment is always there to land on.
  const shown = rows.map((views) => views[0].modId).join(',');
  useEffect(() => {
    const current = getCurrentFocusKey();
    if (current && !doesFocusableExist(current)) setFocus(`mods-tab::show::${show}`);
    // Only when the rows that are shown change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  return (
    <section className="mt-5" aria-label="Mods">
      <SegmentGroup label="Show mods" options={SHOW_OPTIONS} value={show} onChange={setShow} keyPrefix="mods-tab::show" />
      {rows.length === 0 ? (
        <p className="mt-4 text-muted">No mods here yet.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {rows.map((views) => (
            <li key={views[0].modId}>
              <ModRow views={views} inLibrary={inLibrary.has(views[0].modId)} baseArt={baseArt} onOpenMod={onOpenMod} refresh={refresh} onLibraryChanged={onLibraryChanged} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
