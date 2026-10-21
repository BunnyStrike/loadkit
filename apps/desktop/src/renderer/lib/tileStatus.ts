import type { GameLibraryEntry, GameStatus } from '@shared/types';
import type { StatusTone } from '@novalite/rig-ui';

/** The one chip a Games tile shows. Priority: installing, needs repair, update ready, fixes,
 *  installed, not installed. `s` is undefined until the status map arrives. */
export function tileStatus(entry: GameLibraryEntry, s: GameStatus | undefined): { tone: StatusTone; label: string } {
  if (s?.installing?.queued) return { tone: 'info', label: 'Waiting to start' };
  if (s?.installing) return { tone: 'info', label: `Installing ${Math.round(s.installing.percent)}%` };
  if (s?.needsRepair) return { tone: 'danger', label: 'Needs repair' };
  if (s?.updateReady) return { tone: 'warn', label: 'Update ready' };
  const fixes = s?.unappliedFixes ?? 0;
  if (fixes > 0) return { tone: 'accent', label: `${fixes} ${fixes === 1 ? 'fix' : 'fixes'}` };
  return entry.installed ? { tone: 'success', label: 'Installed' } : { tone: 'neutral', label: 'Not installed' };
}
