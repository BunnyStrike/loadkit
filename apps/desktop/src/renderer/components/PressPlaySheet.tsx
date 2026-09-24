import { useEffect, useRef, useState, type ReactNode } from 'react';
import { pause, resume, setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { BenchmarkCheckResult, BenchmarkRefusalReason, BenchmarkReveal } from '@shared/bench-types';
import { FocusProvider } from '../lib/FocusProvider';
import { REFUSAL_CHECK, asSentence } from '../lib/pressPlay';

export const SHEET_START_KEY = 'press-play::start';
export const SHEET_CANCEL_KEY = 'press-play::cancel';
export const SHEET_OK_KEY = 'press-play::ok';

/** A controller-focusable button for Press Play's sheet and reveal. Its own component so each
 *  focusable exists only while its button does. */
export function PressPlayButton({ focusKey, onPress, primary = false, children }: {
  focusKey: string; onPress: () => void; primary?: boolean; children: ReactNode;
}) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} type="button" data-focusable="true" onClick={onPress}
      className={primary
        ? `focus-ring inline-flex items-center gap-2 rounded-sm2 bg-accent px-6 py-3 text-[0.95em] font-semibold text-accent-ink transition hover:brightness-110 ${focused ? 'is-focused' : ''}`
        : `focus-ring rounded-sm2 border border-line-strong bg-s3 px-5 py-3 text-[0.95em] font-medium text-fg transition-colors hover:bg-s4 ${focused ? 'is-focused' : ''}`}>
      {children}
    </button>
  );
}

export function PlayGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" />
    </svg>
  );
}

function Check({ tone, label, detail }: { tone: 'ok' | 'caveat' | 'bad' | 'later'; label: string; detail?: string }) {
  const mark = { ok: '✓', caveat: '!', bad: '✕', later: '·' }[tone];
  const color = { ok: 'text-great', caveat: 'text-playable', bad: 'text-rough', later: 'text-muted' }[tone];
  return (
    <li className="flex gap-2.5">
      <span aria-hidden className={`mt-px w-3 shrink-0 text-center font-semibold ${color}`}>{mark}</span>
      <div>
        <div className="text-[0.9em] text-fg">{label}</div>
        {detail ? <div className={`mt-0.5 text-[0.8em] ${tone === 'bad' ? 'text-rough' : 'text-muted'}`}>{detail}</div> : null}
      </div>
    </li>
  );
}

type Phase =
  | { kind: 'checking' }
  | { kind: 'ready'; check: Extract<BenchmarkCheckResult, { status: 'ready' }> }
  | { kind: 'refused'; reason: BenchmarkRefusalReason; detail: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'starting' };

/** The two answers check() and start() share that aren't refusals, as one sentence each. */
function blockedMessage(status: 'no-target' | 'not-permitted' | 'in-progress'): string {
  if (status === 'in-progress') return 'A benchmark is already running on this machine. Wait for it to finish.';
  if (status === 'not-permitted') return 'Benchmarking isn’t available on this account.';
  return 'There’s no published benchmark for this game any more.';
}

/**
 * Press Play's confirm sheet: the one screen between "Benchmark on this rig" and the game taking
 * over. It says plainly what is about to happen (LoadKit's window closes, the game starts and
 * quits several times, hands off the controller), shows the checks start() will make and their
 * answers, and offers Start only when they pass. A failed check shows which one and why, with
 * only OK: a disabled Start would be a dead button.
 */
export function PressPlaySheet({ gameSlug, gameName, onClose, onRan }: {
  gameSlug: string;
  gameName: string;
  onClose: () => void;
  /** start() answered in this window: a run that ended without destroying it (it failed early). */
  onRan: (reveal: BenchmarkReveal) => void;
}) {
  const api = window.loadkit?.benchmark;
  // typeof, not truthiness: the ambient type says check always exists, but an older preload
  // (a renderer can outlive its preload across an update) may not have it.
  const canCheck = typeof api?.check === 'function';
  const [phase, setPhase] = useState<Phase>(() => (canCheck
    ? { kind: 'checking' }
    : { kind: 'blocked', message: 'Benchmarking isn’t available in this version of LoadKit.' }));
  const phaseRef = useRef(phase);
  const onCloseRef = useRef(onClose);
  useEffect(() => { phaseRef.current = phase; onCloseRef.current = onClose; });

  const { ref, focusKey } = useFocusable({ focusKey: 'press-play', isFocusBoundary: true, trackChildren: true });

  useEffect(() => {
    if (!api || !canCheck) return;
    let live = true;
    api.check(gameSlug).then((r) => {
      if (!live) return;
      if (r.status === 'ready') setPhase({ kind: 'ready', check: r });
      else if (r.status === 'refused') setPhase({ kind: 'refused', reason: r.reason, detail: r.detail });
      else setPhase({ kind: 'blocked', message: blockedMessage(r.status) });
    }).catch(() => { if (live) setPhase({ kind: 'blocked', message: 'LoadKit couldn’t check this rig right now.' }); });
    return () => { live = false; };
  }, [api, canCheck, gameSlug]);

  // Focus follows the phase to the one button that should answer A.
  useEffect(() => {
    if (phase.kind === 'checking') setFocus(SHEET_CANCEL_KEY);
    else if (phase.kind === 'ready') setFocus(SHEET_START_KEY);
    else if (phase.kind === 'refused' || phase.kind === 'blocked') setFocus(SHEET_OK_KEY);
  }, [phase.kind]);

  // Handing over: nothing on this sheet may be pressed any more, by pad or keyboard.
  useEffect(() => {
    if (phase.kind !== 'starting') return;
    pause();
    return () => resume();
  }, [phase.kind]);

  // B / Escape closes the sheet (not the page under it), except while handing over.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (phaseRef.current.kind !== 'starting') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // Once only: a held A (key repeat) or a double click can press Start again before the
  // 'starting' render removes the button.
  const started = useRef(false);
  function start() {
    if (!api || started.current) return;
    started.current = true;
    setPhase({ kind: 'starting' });
    // A measured run destroys this window before start() resolves (Invariant P); its answer is
    // collected by the recreated window through takeReveal. Only an early end lands here.
    api.start(gameSlug, gameName).then((r) => {
      if (r.status === 'ran') {
        if (typeof api.takeReveal === 'function') void api.takeReveal().catch(() => null);
        onRan({ gameSlug, gameName, outcome: r.outcome, unverified: r.unverified });
      } else if (r.status === 'refused') setPhase({ kind: 'refused', reason: r.reason, detail: r.detail });
      else setPhase({ kind: 'blocked', message: blockedMessage(r.status) });
    }).catch(() => setPhase({ kind: 'blocked', message: 'Something went wrong starting the benchmark.' }));
    // The sheet now shows only OK, so there's no way back to Start from here; nothing to reset.
  }

  return (
    <FocusProvider value={focusKey}>
      <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-[rgba(6,7,9,0.74)] p-4 backdrop-blur-sm">
        <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="press-play-title"
          className="flex w-full max-w-[40rem] flex-col gap-6 rounded-[1.25rem] border border-line-strong bg-s2 p-7 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.9)] sm:p-9">
          <div>
            <p className="font-mono text-[0.7em] uppercase tracking-[0.16em] text-accent">
              {phase.kind === 'starting' ? 'Starting benchmark' : 'Benchmark on this rig'}
            </p>
            <h2 id="press-play-title" className="mt-2 font-display text-[2em] font-bold leading-none text-fg">{gameName}</h2>
          </div>

          {phase.kind === 'checking' || phase.kind === 'ready' ? (
            <div>
              <p className="font-mono text-[0.7em] uppercase tracking-[0.14em] text-muted">What happens</p>
              <ol className="mt-3 space-y-2.5 text-[0.92em] leading-relaxed text-fg-2">
                <li><span className="mr-2 font-mono text-muted">1</span>LoadKit closes its window, so nothing of ours competes with the game for the GPU.</li>
                <li><span className="mr-2 font-mono text-muted">2</span>The game starts and quits several times: one warm-up run that’s thrown away, then the measured runs. It takes a few minutes.</li>
                <li><span className="mr-2 font-mono text-muted">3</span><strong className="text-fg">Hands off the controller.</strong> The benchmark drives the game itself.</li>
                <li><span className="mr-2 font-mono text-muted">4</span>LoadKit reopens and shows your result.</li>
              </ol>
            </div>
          ) : null}

          {phase.kind === 'checking' ? (
            <p role="status" className="flex items-center gap-2.5 rounded-sm2 border border-line bg-s1 px-4 py-3 text-[0.88em] text-muted">
              <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-line-strong border-t-accent" />
              Checking this rig…
            </p>
          ) : null}

          {phase.kind === 'ready' ? (
            <ul aria-label="Checks" className="grid gap-3 rounded-sm2 border border-line bg-s1 px-4 py-4 sm:grid-cols-2">
              {phase.check.session !== 'any' ? (
                <Check tone="ok" label={phase.check.session === 'game' ? 'Game Mode' : 'Desktop Mode'}
                  detail="The session this benchmark was verified in" />
              ) : null}
              {phase.check.buildChecked ? (
                phase.check.unverified
                  ? <Check tone="caveat" label="Game build not confirmed" detail="It differs from the verified build or couldn’t be read. The result will say so." />
                  : <Check tone="ok" label="Installed build matches" detail="The build this benchmark was verified on" />
              ) : null}
              <Check tone="ok" label="Render resolution known" detail="So the result can be sealed" />
              <Check tone="later" label="Benchmark runner" detail="Downloaded and checked after you press Start" />
              {phase.check.limiters.lift.some((l) => l.layer === 'game') ? <Check tone="ok" label="Game vsync off for the run" /> : null}
              {phase.check.limiters.lift.some((l) => l.layer === 'proton') ? <Check tone="ok" label="Proton vsync override for the run" /> : null}
              {phase.check.limiters.cannot.length > 0 ? (
                <Check tone="caveat" label="Results may cap at your display’s refresh rate"
                  detail={`${[...new Set(phase.check.limiters.cannot.map((c) => c.reason))].join(' ')} Turn off vsync in the game’s own settings to measure uncapped.`} />
              ) : null}
            </ul>
          ) : null}

          {phase.kind === 'ready' && phase.check.limiters.lift.length > 0 ? (
            <p className="text-[0.82em] text-muted">{phase.check.limiters.lift.length > 1 ? 'Both are put back when the run ends.' : 'It’s put back when the run ends.'}</p>
          ) : null}

          {phase.kind === 'refused' ? (
            <div className="space-y-4">
              <div className="rounded-sm2 border border-rough/40 bg-rough/10 px-4 py-3">
                <p className="font-semibold text-fg">Can’t start yet</p>
                <p className="mt-1 text-[0.88em] text-fg-2">One thing needs changing first. Nothing has run.</p>
              </div>
              <ul><Check tone="bad" label={REFUSAL_CHECK[phase.reason] ?? 'Check'} detail={asSentence(phase.detail)} /></ul>
            </div>
          ) : null}

          {phase.kind === 'blocked' ? (
            <p role="alert" className="rounded-sm2 border border-line-strong bg-s1 px-4 py-3 text-[0.92em] text-fg-2">{phase.message}</p>
          ) : null}

          {phase.kind === 'starting' ? (
            <div role="status" className="flex items-start gap-3 rounded-sm2 border border-line bg-s1 px-4 py-4">
              <span aria-hidden className="mt-0.5 h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-accent" />
              <div>
                <p className="font-semibold text-fg">Your screen will go dark in a moment.</p>
                <p className="mt-1 text-[0.88em] text-muted">
                  LoadKit is getting the benchmark runner ready, then handing over to the game. Leave the
                  controller alone until LoadKit comes back. It will, on its own, with your result.
                </p>
              </div>
            </div>
          ) : null}

          {phase.kind === 'checking' || phase.kind === 'ready' ? (
            <div className="flex flex-wrap items-center gap-3">
              {phase.kind === 'ready' ? (
                <PressPlayButton primary focusKey={SHEET_START_KEY} onPress={start}>
                  <PlayGlyph />{phase.check.limiters.cannot.length > 0 ? 'Run anyway' : 'Start benchmark'}
                </PressPlayButton>
              ) : null}
              <PressPlayButton focusKey={SHEET_CANCEL_KEY} onPress={onClose}>Not now</PressPlayButton>
            </div>
          ) : null}

          {phase.kind === 'refused' || phase.kind === 'blocked' ? (
            <div><PressPlayButton focusKey={SHEET_OK_KEY} onPress={onClose}>OK</PressPlayButton></div>
          ) : null}
        </div>
      </div>
    </FocusProvider>
  );
}
