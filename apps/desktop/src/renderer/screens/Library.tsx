import { useMemo, useState } from 'react';
import { useAtomValue } from 'jotai';
import type { AppEntry } from '@shared/types';
import { Grid } from '../components/Grid';
import { VirtualKeyboard } from '../components/VirtualKeyboard';
import { modalityAtom } from '../input/inputMode';

export function Library({ entries, onOpen }: { entries: AppEntry[]; onOpen: (e: AppEntry) => void }) {
  const [query, setQuery] = useState('');
  const [osk, setOsk] = useState(false);
  const modality = useAtomValue(modalityAtom);
  const filtered = useMemo(
    () => entries.filter((e) => e.name.toLowerCase().includes(query.toLowerCase())),
    [entries, query]);
  return (
    <div className="app-shell">
      <h1 className="mb-4 text-2xl font-bold">Library</h1>
      <input className="mb-4 w-full max-w-md rounded bg-surface px-3 py-2" placeholder="Search"
        value={query} onChange={(e) => setQuery(e.target.value)}
        onFocus={() => { if (modality === 'gamepad') setOsk(true); }} />
      {osk && (
        <div className="mb-4"><VirtualKeyboard value={query} onChange={setQuery} onClose={() => setOsk(false)} /></div>
      )}
      {filtered.length === 0
        ? <p className="opacity-60">No results.</p>
        : <Grid entries={filtered} onSelect={onOpen} />}
    </div>
  );
}
