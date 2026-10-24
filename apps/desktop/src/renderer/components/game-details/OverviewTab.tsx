import type { ReactNode } from 'react';
import { FocusButton } from '../FocusButton';

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-sm2 border border-line bg-surface p-4">
      <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">{title}</h2>
      <div className="mt-2 text-[0.9em] text-fg">{children}</div>
    </section>
  );
}

/** The Overview tab: a grid of short cards. Each one points at a longer tab rather than
 *  repeating it. */
export function OverviewTab({ deviceNotes, rigReadout, fixesApplied, fixesAvailable, onSeeFixes, emptyMessage, recoveryNote, catalogNotes, modsCard }: {
  /** Setup notes for this device (Apple Silicon on a Mac). */
  deviceNotes?: ReactNode;
  /** "On this rig" benchmark readout, for games Loadkit has a catalog entry for. */
  rigReadout?: ReactNode;
  fixesApplied: number;
  fixesAvailable: number;
  /** Present only when there is a Fixes tab to go to. */
  onSeeFixes?: () => void;
  emptyMessage?: string;
  /** One line (with a button to Fixes) when there are saved changes to restore. */
  recoveryNote?: ReactNode;
  /** Catalog status and saved-change recovery. Shown here only when there is no Fixes tab, so
   *  neither is lost for a game with no fixes. */
  catalogNotes?: ReactNode;
  /** "Mods for this game" card, supplied by the mods feature. Nothing when a game has none. */
  modsCard?: ReactNode;
}) {
  return (
    <div className="mt-5 grid gap-4 md:grid-cols-2" data-testid="overview-grid">
      <Card title="On this device">
        <p>Installed and ready to play.</p>
        {deviceNotes}
      </Card>
      <Card title="Fixes">
        <p>
          {fixesApplied > 0
            ? `${fixesApplied} ${fixesApplied === 1 ? 'fix' : 'fixes'} applied`
            : fixesAvailable > 0 ? 'No fixes applied yet.' : (emptyMessage ?? 'No fixes for this game.')}
          {fixesAvailable > 0 && fixesApplied > 0 ? ` of ${fixesAvailable} available.` : fixesApplied > 0 ? '.' : ''}
        </p>
        {onSeeFixes ? (
          <div className="mt-2"><FocusButton focusKey="game-details::see-fixes" variant="secondary" onPress={onSeeFixes}>See Fixes</FocusButton></div>
        ) : null}
        {recoveryNote}
        {catalogNotes}
      </Card>
      {rigReadout}
      {modsCard}
    </div>
  );
}
