import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { RecipeRecoveryEntry } from '@shared/types';
import { suppressAutoApply } from '../lib/prelaunch';
function RecoveryAction({ row, gameKey, restored }: { row: RecipeRecoveryEntry; gameKey: string; restored(): void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const press = async () => {
    if (busy || row.recoveryNeeded) return;
    if (!confirm) { setConfirm(true); return; }
    setBusy(true); setError(false);
    try { const result = await window.loadkit.revertRecipe(row.recipeId, gameKey); if (!result.ok) setError(true); else { suppressAutoApply(gameKey, row.recipeId); restored(); } }
    catch { setError(true); }
    finally { setBusy(false); setConfirm(false); }
  };
  const { ref, focused } = useFocusable({ focusKey: `recipe-recovery::${row.recipeId}`, onEnterPress: press });
  return <div className="rounded-sm2 border border-line p-3">
    <p>Saved recipe {row.recipeId} · {row.appliedAt}</p>
    <>
      {confirm && <p>Restore the original saved files? This can replace edits made since applying the recipe. Leave this page to cancel.</p>}
      <button ref={ref} data-focusable="true" onClick={press} disabled={busy}
        className={`focus-ring mt-2 rounded-sm2 border border-line px-3 py-2 ${focused ? 'is-focused' : ''}`}>
        {busy ? 'Restoring…' : confirm ? 'Confirm restore' : 'Restore saved changes'}
      </button>
    </>
    {error && <p role="alert">The saved changes could not be restored. Your backups have been retained.</p>}
  </div>;
}
export function RecipeRecovery({ gameKey }: { gameKey: string }) {
  const [rows, setRows] = useState<RecipeRecoveryEntry[]>([]);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void window.loadkit.listRecipeRecovery?.(gameKey).then(value => { if (active) { setRows(value); setError(false); } }).catch(() => { if (active) { setRows([]); setError(true); } });
    return () => { active = false; };
  }, [gameKey, revision]);
  if (!rows.length && !error) return null;
  return <section aria-label="Saved changes" className="my-4">
    <h2 className="font-semibold">Saved changes</h2>
    <p className="text-muted">Previous changes can be restored independently of the current catalog.</p>
    {error && <p role="alert">Saved recipe history is unavailable. No backups have been changed.</p>}
    <ul className="mt-2 space-y-2">{rows.map(row => <li key={row.recipeId}>{row.recoveryNeeded ? <p>Saved recipe {row.recipeId} · {row.appliedAt}. Manual recovery is required. Saved backups have been retained.</p> : <RecoveryAction row={row} gameKey={gameKey} restored={() => setRevision(value => value + 1)} />}</li>)}</ul>
  </section>;
}
