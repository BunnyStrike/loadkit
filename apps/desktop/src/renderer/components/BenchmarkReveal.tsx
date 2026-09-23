import { useEffect, useRef } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { BenchmarkOutcome, BenchmarkReveal as Reveal } from '@shared/bench-types';
import { FocusProvider } from '../lib/FocusProvider';
import { asSentence, revealHeadline, timelineFrom, type TimelineRow } from '../lib/pressPlay';
import { GameHero } from './GameHero';
import { RigReadout } from './RigReadout';
import { PlayGlyph, PressPlayButton } from './PressPlaySheet';

export const REVEAL_DONE_KEY = 'press-play::reveal::done';
export const REVEAL_AGAIN_KEY = 'press-play::reveal::again';

/** Below this many sealed passes a run isn't authoritative (Benchmark.tsx's same rule). */
const AUTHORITATIVE_PASS_COUNT = 3;

function Timeline({ rows }: { rows: TimelineRow[] }) {
  const dot = { ok: 'bg-great', bad: 'bg-rough', info: 'bg-muted' };
  return (
    <section aria-labelledby="reveal-timeline" className="rounded-2xl border border-line bg-s1 p-5">
      <h2 id="reveal-timeline" className="font-mono text-[0.7em] uppercase tracking-[0.14em] text-muted">What happened</h2>
      <ol className="mt-4 space-y-3.5">
        {rows.map((r, i) => (
          <li key={i} className="grid grid-cols-[3.2em_0.6em_minmax(0,1fr)] gap-2.5">
            <span className="pt-px font-mono text-[0.78em] text-muted">{r.at ?? ''}</span>
            <span aria-hidden className={`mt-1.5 h-2 w-2 rounded-full ${dot[r.tone]}`} />
            <div className="min-w-0">
              <div className="text-[0.9em] text-fg">{r.label}</div>
              {r.detail ? <div className="mt-0.5 break-words font-mono text-[0.72em] text-muted">{r.detail}</div> : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function NoResult({ outcome }: { outcome: Exclude<BenchmarkOutcome, { kind: 'success' }> }) {
  const why = outcome.kind === 'failed'
    ? asSentence(outcome.error)
    : outcome.kind === 'abandoned'
      ? 'The run stopped before it reached the end.'
      : 'The run’s status file was missing or unreadable, so LoadKit can’t say what happened. That isn’t the same as a failed run.';
  return (
    <div className="rounded-2xl border border-rough/35 bg-s1 p-5">
      <p className="font-mono text-[0.7em] uppercase tracking-[0.14em] text-rough">No result from this run</p>
      <p className="mt-2 text-[1.1em] font-semibold leading-snug text-fg">{why}</p>
      <p className="mt-2 text-[0.88em] leading-relaxed text-fg-2">A run that doesn’t finish isn’t a result, so there’s no number to show from it.</p>
    </div>
  );
}

/**
 * Press Play's result reveal: what the window LoadKit recreated after a run shows first. The
 * numbers come from the sealed bundles on disk (the same "On this rig" readout the game page
 * shows), never from the status file; the status file only supplies "What happened".
 */
export function BenchmarkReveal({ reveal, onDone, onRunAgain }: {
  reveal: Reveal; onDone: () => void; onRunAgain: () => void;
}) {
  const { outcome } = reveal;
  const head = revealHeadline(outcome);
  const { ref, focusKey } = useFocusable({ focusKey: 'press-play::reveal', isFocusBoundary: true, trackChildren: true });
  useEffect(() => { setFocus(head.ok ? REVEAL_DONE_KEY : REVEAL_AGAIN_KEY); }, [head.ok]);

  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onDoneRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const passes = outcome.kind === 'success' ? outcome.bundles.length : 0;
  const again = <PressPlayButton primary={!head.ok} focusKey={REVEAL_AGAIN_KEY} onPress={onRunAgain}>
    {head.ok ? 'Run again' : <><PlayGlyph />Try again</>}
  </PressPlayButton>;
  const done = <PressPlayButton primary={head.ok} focusKey={REVEAL_DONE_KEY} onPress={onDone}>Done</PressPlayButton>;

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="reveal-title" data-testid="benchmark-reveal"
        className="fixed inset-0 z-[60] overflow-y-auto bg-bg">
        <GameHero name={reveal.gameName} art={{}} wide
          top={<p className="font-mono text-[0.72em] uppercase tracking-[0.14em] text-muted">{head.eyebrow} · just now</p>} />
        <span id="reveal-title" className="sr-only">{head.eyebrow}: {reveal.gameName}</span>
        <div className="mx-auto grid w-full max-w-[72rem] gap-6 px-5 pb-10 lg:grid-cols-[minmax(0,1fr)_26em] lg:gap-10">
          <div className="flex min-w-0 flex-col gap-4">
            {outcome.kind === 'success' ? <RigReadout gameSlug={reveal.gameSlug} /> : <NoResult outcome={outcome} />}
            {outcome.kind === 'success' && passes < AUTHORITATIVE_PASS_COUNT ? (
              <p className="text-[0.85em] text-playable">
                {passes === 1 ? 'One measured pass' : `${passes} measured passes`}: fewer than {AUTHORITATIVE_PASS_COUNT}, so this isn’t authoritative yet.
              </p>
            ) : null}
            {outcome.kind === 'success' && reveal.unverified ? (
              <p className="text-[0.85em] text-playable">Measured on a game build LoadKit couldn’t confirm against the verified one.</p>
            ) : null}
            {outcome.windowRestoreFailed ? (
              <p className="text-[0.85em] text-muted">LoadKit couldn’t reopen its window by itself after this run. The result is unaffected.</p>
            ) : null}
            <div className="flex flex-wrap gap-3">{head.ok ? <>{done}{again}</> : <>{again}{done}</>}</div>
          </div>
          <Timeline rows={timelineFrom(outcome)} />
        </div>
      </div>
    </FocusProvider>
  );
}
