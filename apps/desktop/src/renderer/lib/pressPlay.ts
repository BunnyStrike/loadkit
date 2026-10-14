import { atom } from 'jotai';
import type { BenchmarkOutcome, BenchmarkRefusalReason, BenchmarkReveal, StatusEvent } from '@shared/bench-types';

/**
 * Press Play: one press from "untested" to a measured result. What is on screen above the route:
 * nothing, the confirm sheet for one game, or the result reveal of the run that just came back.
 * App-level (PressPlayLayer renders it) because the reveal arrives in a window that has not
 * navigated anywhere yet, and because the sheet must outlive a route change under it.
 */
export type PressPlayState =
  | null
  | { kind: 'sheet'; gameSlug: string; gameName: string }
  | { kind: 'reveal'; reveal: BenchmarkReveal };

export const pressPlayAtom = atom<PressPlayState>(null);

/** Which check a refusal failed, as the confirm sheet labels it. */
export const REFUSAL_CHECK: Record<BenchmarkRefusalReason, string> = {
  'session-mode': 'Session',
  'build-mismatch': 'Installed game build',
  'build-unknown': 'Installed game build',
  'device-class': 'This device',
  'unsupported-os': 'Operating system',
  'runner-unavailable': 'Benchmark runner',
  'doctor-failed': 'System check',
  'display-resolution': 'Render resolution',
  'target-invalid': 'Benchmark recipe',
};

/** preflight's details are sentence fragments ("switch to Game Mode to run this benchmark"). */
export function asSentence(detail: string): string {
  const t = detail.trim();
  if (!t) return t;
  const cap = t[0].toUpperCase() + t.slice(1);
  return /[.!?]$/.test(cap) ? cap : `${cap}.`;
}

export interface TimelineRow {
  /** HH:MM, or null when LoadKit has no timestamp for the step. */
  at: string | null;
  label: string;
  detail?: string;
  tone: 'ok' | 'bad' | 'info';
}

function clock(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 8)}…` : hash;
}

/**
 * "What happened", replayed from the run's own status events once LoadKit is back. There is no
 * live view of a measured run (Invariant P: LoadKit's window does not exist while it runs), so
 * this record is the only progress a player sees, and it claims only what the events say: a pass
 * reads as measured only when rigbench reported its bundle sealed.
 */
export function timelineFrom(outcome: BenchmarkOutcome): TimelineRow[] {
  const events: StatusEvent[] = outcome.kind === 'success' || outcome.kind === 'failed' ? outcome.events : [];
  // No time on this row: the window closes before the discarded warm-up, and these events are
  // the measured run's, which starts minutes later. LoadKit has no clock reading for it.
  const rows: TimelineRow[] = [{ at: null, label: 'Loadkit closed', detail: 'Nothing of Loadkit’s on screen during the run', tone: 'info' }];
  // The warm-up leaves no events of its own here (it is a separate rigbench run, and its status
  // file is deleted), so only what the outcome recorded about it is said, and nothing when that
  // isn't known.
  if (outcome.warmup === 'warm') rows.push({ at: null, label: 'Warm-up', detail: 'Thrown away · shader cache warmed before measuring', tone: 'ok' });
  // 'cold' is rigbench's classification, not a claim about the warm-up: it also covers a warm-up
  // that finished but couldn't be counted, so the copy says only what is known.
  if (outcome.warmup === 'cold') rows.push({ at: null, label: 'Warm-up not counted', detail: 'The measured passes weren’t marked cache-warmed', tone: 'bad' });

  // Frame limiters lifted for an uncapped run (Task 8's --uncap), reported before the pass rows so
  // the reader sees what changed before what it changed. `label` maps rigbench's status details
  // ("game: Vertical Sync", "dxvk: syncInterval") to the layer names Press Play's copy uses.
  const lifted = events.filter((e) => e.kind === 'limiter_lifted' && e.detail).map((e) => e.detail as string);
  if (lifted.length > 0) {
    const names = lifted.map((l) => (l.startsWith('dxvk:') ? 'Proton vsync' : l.startsWith('game:') ? 'Game vsync' : l));
    rows.push({ at: clock(events.find((e) => e.kind === 'limiter_lifted')!.at), label: 'Frame limits lifted', detail: [...new Set(names)].join(', '), tone: 'ok' });
  }

  // Split the events into passes at each pass_started.
  const passes: StatusEvent[][] = [];
  for (const ev of events) {
    if (ev.kind === 'pass_started') passes.push([ev]);
    else if (passes.length > 0) passes[passes.length - 1].push(ev);
  }
  passes.forEach((pass, i) => {
    const n = i + 1;
    const at = clock(pass[0].at);
    const sealedAt = pass.findIndex((e) => e.kind === 'bundle_sealed' && e.detail);
    const stopFailed = pass.find((e) => e.kind === 'stop_failed');
    if (sealedAt >= 0) {
      rows.push({ at, label: `Pass ${n} measured`, detail: `Captured and sealed · ${shortHash(pass[sealedAt].detail as string)}`, tone: 'ok' });
    } else if (i === passes.length - 1 && outcome.kind === 'failed') {
      rows.push({ at, label: `Pass ${n} stopped`, detail: outcome.error, tone: 'bad' });
    } else {
      rows.push({ at, label: `Pass ${n} not kept`, detail: 'No sealed result from this pass', tone: 'bad' });
    }
    if (stopFailed) rows.push({ at: clock(stopFailed.at), label: 'The game didn’t close cleanly', detail: stopFailed.detail, tone: 'bad' });
  });

  if (passes.length === 0 && outcome.kind === 'failed') {
    rows.push({ at: events.at(-1) ? clock(events.at(-1)!.at) : null, label: 'Stopped before a pass began', detail: outcome.error, tone: 'bad' });
  }
  // Restoring the limiters lifted above, once the run is done. A failed or skipped restore is
  // reported per-event (each names its own file/reason); a clean restore gets one summary row.
  const restoreFailed = events.filter((e) => e.kind === 'limiter_restore_failed');
  const restoreSkipped = events.filter((e) => e.kind === 'limiter_restore_skipped');
  for (const e of restoreFailed) rows.push({ at: clock(e.at), label: 'A frame limit couldn’t be put back', detail: `${e.detail ?? ''} · Loadkit retries on next launch`, tone: 'bad' });
  for (const e of restoreSkipped) rows.push({ at: clock(e.at), label: 'A frame-limit file changed during the run', detail: `${e.detail ?? ''} · check that file if the game’s frame rate or tearing looks wrong`, tone: 'bad' });
  if (lifted.length > 0 && restoreFailed.length === 0 && events.some((e) => e.kind === 'limiter_restored')) {
    rows.push({ at: null, label: 'Frame limits put back', tone: 'ok' });
  }

  rows.push({ at: null, label: 'Loadkit reopened', detail: 'Read the run’s own record', tone: 'info' });
  return rows;
}

/** The reveal's headline for each way a run can end. */
export function revealHeadline(outcome: BenchmarkOutcome): { eyebrow: string; ok: boolean } {
  if (outcome.kind === 'success') return { eyebrow: 'Benchmark complete', ok: true };
  if (outcome.kind === 'unknown') return { eyebrow: 'Loadkit couldn’t see how the benchmark ended', ok: false };
  return { eyebrow: 'Benchmark didn’t finish', ok: false };
}
