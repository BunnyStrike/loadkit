import { useEffect, useRef, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { GameStorageState } from '@shared/game-storage';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';

function Button({ label, action, busy }: { label: string; action(): void; busy: boolean }) {
  const scroll = useFocusScroll();
  const { ref, focused, focusKey } = useFocusable({ onEnterPress: () => { if (!busy) action(); }, onFocus: scroll });
  const hover = useHoverFocus(focusKey);
  return <button ref={ref} type="button" data-focusable="true" aria-disabled={busy} onMouseEnter={hover}
    onClick={() => { if (!busy) action(); }} className={`focus-ring rounded-sm2 border border-line bg-surface px-4 py-2 text-[0.8em] text-fg ${focused ? 'is-focused' : ''}`}>{label}</button>;
}
const reasons = {
  missing: 'This drive is disconnected. Reconnect it or choose another folder.',
  changed: 'This folder is on a different drive or its location changed. Choose the folder again before installing.',
  'read-only': 'You do not have write access to this folder. Choose another folder.',
  unavailable: 'This folder or its free space could not be checked. Reconnect the drive or choose another folder.',
  available: '',
};
function free(bytes: number | null) { return bytes === null ? 'Free space unavailable' : `${(bytes / 1024 ** 3).toFixed(1)} GB free`; }
export function GameStorage() {
  const api = window.loadkit?.gameStorage;
  const [state, setState] = useState<GameStorageState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const live = useRef(false);
  const working = useRef(false);
  const sequence = useRef(0);
  useEffect(() => {
    live.current = true;
    const n = ++sequence.current;
    void api?.get().then(result => { if (live.current && n === sequence.current) setState(result); })
      .catch(() => { if (live.current && n === sequence.current) setError(true); });
    return () => { live.current = false; };
  }, [api]);
  async function run(action: () => Promise<GameStorageState>) {
    if (working.current) return;
    working.current = true;
    ++sequence.current;
    setBusy(true); setError(false);
    try { const next = await action(); if (live.current) setState(next); }
    catch { if (live.current) setError(true); }
    finally { working.current = false; if (live.current) setBusy(false); }
  }
  if (!api) return null;
  return <section aria-label="Game storage" aria-busy={busy} className="mb-5 rounded-tile border border-line bg-surface/80 p-5">
    <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Game storage</h2>
    <p className="mt-2 text-[0.82em] text-muted">Default folder for future Loadkit-managed game installs on this machine. Choosing a folder does not move existing games.</p>
    {state && <div className="my-3 text-[0.85em]">
      <p>{state.remembered ? 'Saved game folder' : 'Suggested game folder'}</p>
      <p className="break-all text-muted">{state.selected.path}</p>
      <p className="text-muted">{free(state.selected.freeBytes)}</p>
      {state.selected.status !== 'available' && <p role="status" className="mt-2 text-muted">{reasons[state.selected.status]}</p>}
    </div>}
    {!state && !error && <p className="my-3 text-muted">Checking game storage…</p>}
    {error && <p role="alert" className="my-3 text-muted">Could not check or save the game folder. Retry, or choose an available folder.</p>}
    <div className="mt-3 flex flex-wrap gap-2">
      <Button label="Choose folder…" busy={busy} action={() => void run(api.browse)} />
      <Button label={busy ? 'Checking…' : 'Refresh storage'} busy={busy} action={() => void run(api.get)} />
      {state?.choices.map(choice => <Button key={choice.id} label={`Use ${choice.label} · ${free(choice.freeBytes)}`}
        busy={busy || choice.status !== 'available'} action={() => void run(() => api.select(choice.id))} />)}
    </div>
  </section>;
}
