import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { BenchmarkOutcome, BenchmarkTarget, StatusEvent } from '@shared/bench-types';
import type { OSPlatform } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { Screen } from '../components/Screen';

// Same "no themed token for this" idiom RecipeView.tsx already uses.
const WARN = 'text-[color:var(--danger,#ff5f6d)]';
const WARN_BORDER = 'border-[color:var(--danger,#ff5f6d)]';

// couchrig's provenance gate requires at least this many sealed passes before a result is
// approved (see the plan's "One pass is not three" honesty rule) — a local run under this count
// must never read as authoritative.
const AUTHORITATIVE_PASS_COUNT = 3;

// rigbench's real, hardware-verified `events[]` kind vocabulary (see bench-types.ts's
// StatusEvent comment and the design spec's "rigbench changes" section) does not yet include a
// frame-cap event — the cap detector that exists today runs at bundle-seal time and records
// `frame_cap_hz` on the SEALED BUNDLE's manifest (apps/couchrig/lib/rigbench/bundle.ts's
// RigAggregate.frame_cap_hz), which Loadkit's local run never reads (out of scope for Layer 1 —
// it only ever reads the status file, once, per run.ts's module header). StatusEvent.kind is
// deliberately typed as a bare `string`, not an enum, precisely so a future rigbench build can
// start emitting a `frame_cap_detected` event (detail: the capped Hz) without any Loadkit release
// — this checks for exactly that kind, forward-compatible but INERT until rigbench actually
// emits it. Until then this UI rule has no live data to act on; see the task report for why that
// is a recorded, deliberate gap rather than a silent one.
function isFrameCapped(events: StatusEvent[]): { capped: boolean; hz?: string } {
  const ev = events.find((e) => e.kind === 'frame_cap_detected');
  return ev ? { capped: true, hz: ev.detail } : { capped: false };
}

function StartButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring rounded-sm2 bg-accent px-5 py-2.5 font-display text-[0.82em] font-semibold
        uppercase tracking-wide text-accent-ink shadow-[0_0_20px_-4px_var(--accent-glow)]
        transition hover:brightness-110 ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring mt-8 rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Back
    </button>
  );
}

/** ONE cohesive "Benchmark" affordance: fetches the target for `gameSlug` and renders a start
 *  button ONLY when one exists and the OS has a rigbench build. Renders `null` — not a disabled
 *  button — for every other case, per the honesty rule: "a dead button is a worse lie than no
 *  button." The data-fetching/OS-gating effect lives entirely in this OUTER component so the
 *  inner button (StartButton, above) can call useFocusable unconditionally on every one of ITS
 *  OWN renders — it only ever mounts once a target is known to exist, so React's rules of hooks
 *  are never at odds with "absent, not disabled". */
export function BenchmarkAffordance({
  gameSlug, os, onStart,
}: { gameSlug: string; os: OSPlatform; onStart: (target: BenchmarkTarget) => void }) {
  // The fetched target is stored WITH the (os, gameSlug) it was fetched for, and staleness is
  // derived rather than written. The obvious shape — a bare `target` plus a `setTarget(null)` at
  // the top of the effect — kept showing the PREVIOUS game's button for one render after the prop
  // changed (the effect runs after that render), and cost a cascading re-render to clear it
  // (react-hooks/set-state-in-effect). Comparing keys during render closes both.
  const key = `${os}\u0000${gameSlug}`;
  const [fetched, setFetched] = useState<{ key: string; target: BenchmarkTarget | null }>(
    { key: '', target: null },
  );
  const target = fetched.key === key ? fetched.target : null;

  useEffect(() => {
    // No darwin rigbench build and there will not be one (see runner.ts's toRunnerPlatform) —
    // skip the IPC round-trip entirely rather than fetch a target we already know cannot run.
    if (os === 'macos' || !window.loadkit?.benchmark) return;
    let live = true;
    window.loadkit.benchmark.getTarget(gameSlug)
      .then((t) => { if (live) setFetched({ key, target: t }); })
      .catch(() => {});
    return () => { live = false; };
  }, [gameSlug, os, key]);

  if (os === 'macos' || !target) return null;
  return <StartButton label="Benchmark" onPress={() => onStart(target)} />;
}

type Phase =
  | { kind: 'checking' }
  | { kind: 'in-progress' }
  | { kind: 'not-permitted' }
  | { kind: 'no-target' }
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'refused'; detail: string }
  | { kind: 'error'; message: string }
  | { kind: 'result'; outcome: BenchmarkOutcome; unverified?: boolean };

/** One actionable sentence per PreflightReason (preflight.ts already produces exactly this text —
 *  session-mode's own detail literally says "switch to ... Mode", build-mismatch's says "verified
 *  against a different build" in different words). Rendering `detail` directly is deliberate: it
 *  is already the actionable sentence the brief requires, never a stack trace. */
function RefusedView({ detail }: { detail: string }) {
  return (
    <p className={`rounded-sm2 border ${WARN_BORDER} bg-surface/60 p-3 text-[0.85em] ${WARN}`}>
      {detail}
    </p>
  );
}

function ResultView({ outcome, unverified }: { outcome: BenchmarkOutcome; unverified?: boolean }) {
  return (
    <div className="space-y-3">
      {/* windowRestoreFailed is additive to every outcome kind (see bench-types.ts's comment) —
          surfaced first and unconditionally so it can never be swallowed by a kind-specific
          branch below.
          Wording follows from the quit guard (final review, Critical 1): this flag is only ever
          set by run.ts's startBenchmark (reattach never touches the window), and a run that ends
          with no window now quits rather than leaving a headless process holding the
          single-instance lock — so by the time anyone can READ this line, they have already
          reopened Loadkit themselves. The old copy told them to do the thing they had just done. */}
      {outcome.windowRestoreFailed ? (
        <p className={`rounded-sm2 border ${WARN_BORDER} bg-surface/60 p-3 text-[0.85em] ${WARN}`}>
          Loadkit could not recreate its window after this run and had to be reopened. The result
          below is unaffected — nothing about the measurement depends on the window coming back.
        </p>
      ) : null}

      {outcome.kind === 'unknown' ? (
        <p className="text-[0.9em] text-muted">
          No result could be determined — the status file was missing or unreadable. This is not a
          failed run; it means Loadkit couldn&apos;t observe what happened.
        </p>
      ) : null}

      {outcome.kind === 'abandoned' ? (
        <p className="text-[0.9em] text-muted">The run did not finish. No result was produced.</p>
      ) : null}

      {outcome.kind === 'failed' ? (
        <p className={`rounded-sm2 border ${WARN_BORDER} bg-surface/60 p-3 text-[0.85em] ${WARN}`}>
          Run failed: {outcome.error}
        </p>
      ) : null}

      {outcome.kind === 'success' ? (
        <>
          {/* `unverified !== false`, not a bare truthiness check on `unverified` (fix round 2,
              Important 2): `undefined` and `true` must render IDENTICALLY as uncertain. A result
              recovered via reattach() for a crash-recovered run (run.ts's own path, not the
              routine persisted-result one) has no channel to carry preflight's `unverified` flag
              at all — RunIntent never recorded it — so it arrives here as `undefined`, not
              `false`. Treating absence as "confirmed verified" is exactly the silence-reads-as-
              confirmation defect Important 1 just fixed for frame-cap, left unapplied to this
              field; only an EXPLICIT `false` (a real preflight() call actually confirmed the
              build) may suppress this notice. */}
          {unverified !== false ? (
            <p className={`rounded-sm2 border ${WARN_BORDER} bg-surface/60 p-3 text-[0.85em] ${WARN}`}>
              This result was captured against an unverified (or unconfirmable) installed build —
              treat it with caution.
            </p>
          ) : null}

          {/* Frame-cap is prominent, not buried — and "prominent" has to mean something even when
              isFrameCapped has no data (fix round 1, Important 1): most users' FIRST result on a
              60 Hz panel IS capped, so silence here would read as "confirmed not capped", which is
              a claim Loadkit cannot actually make (see isFrameCapped's own comment — there is
              currently no live data source for this at all). Rendering nothing until real data
              exists was honest in the code; it was not honest in the pixels. So every success
              renders EXACTLY ONE of these two lines — never neither. */}
          {isFrameCapped(outcome.events).capped ? (
            <p role="alert" className={`rounded-sm2 border ${WARN_BORDER} bg-surface/60 p-3 text-[0.9em] font-semibold ${WARN}`}>
              FRAME-CAPPED{isFrameCapped(outcome.events).hz ? ` at ${isFrameCapped(outcome.events).hz} Hz` : ''} — this
              is not a throughput number. The panel refresh rate limited the capture; treat this
              result as pacing/stutter evidence only.
            </p>
          ) : (
            <p className="text-[0.82em] text-muted-2">
              Loadkit cannot determine whether this run was frame-capped. Most first results on a
              60 Hz panel are — do not treat this number as confirmed throughput.
            </p>
          )}

          {outcome.bundles.length < AUTHORITATIVE_PASS_COUNT ? (
            <p className="text-[0.82em] text-muted-2">
              {outcome.bundles.length === 1 ? 'Single pass' : `${outcome.bundles.length} passes`} —
              not yet authoritative. couchrig requires at least {AUTHORITATIVE_PASS_COUNT} passes
              before a result is approved.
            </p>
          ) : null}

          <div>
            <h2 className="font-display text-[0.8em] font-semibold uppercase tracking-wider text-muted">
              Bundle hash
            </h2>
            {outcome.bundles.length > 0 ? (
              <ul className="mt-1.5 space-y-1">
                {outcome.bundles.map((b) => (
                  <li key={b.runId} className="w-fit rounded-sm2 bg-surface-2 px-2 py-1 font-mono text-[0.82em] text-fg">
                    {b.bundleHash}
                  </li>
                ))}
              </ul>
            ) : (
              // No sealed bundle to attribute a hash to — per "no number without its bundle
              // hash", this must never be dressed up as a result.
              <p className="mt-1.5 text-[0.85em] text-muted">No sealed bundle was recorded for this run.</p>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** The Benchmark run/result screen. On mount, checks reattach() BEFORE ever offering to start —
 *  ReattachResult's 'in-progress' means a detached rigbench run from a previous Loadkit session
 *  is still driving THIS game right now; starting a second one produces bogus timeouts and
 *  phantom bundles (see bench-types.ts's ReattachResult comment), so that state must suppress the
 *  start affordance entirely, not merely disable it. */
export function Benchmark({ target, gameName, onBack }: { target: BenchmarkTarget; gameName: string; onBack: () => void }) {
  // 'error' straight from the initialiser when the IPC is missing: whether the preload bridge
  // exposes `benchmark` is settled before first render, so raising it from the effect below only
  // bought a throwaway "checking" frame and a cascading re-render (react-hooks/set-state-in-effect).
  const [phase, setPhase] = useState<Phase>(() => (window.loadkit?.benchmark
    ? { kind: 'checking' }
    : { kind: 'error', message: 'Benchmarking is not available.' }));

  const { ref, focusKey } = useFocusable({
    focusKey: 'benchmark-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  useEffect(() => {
    if (!window.loadkit?.benchmark) return; // already reported by the initialiser above
    let live = true;
    // Scoped to THIS game's slug (fix round 2, Critical) — reattach() claims a pending result
    // only when it belongs to `target.gameSlug`; a different game's result is never delivered
    // here, so this screen can never display evidence measured for a different game under this
    // game's name.
    window.loadkit.benchmark.reattach(target.gameSlug).then((r) => {
      if (!live) return;
      if (r.status === 'in-progress') setPhase({ kind: 'in-progress' });
      // r.unverified (fix round 1, Important 2): a persisted result recovered via reattach()
      // carries its own unverified flag (see bench/service.ts's reattachWithLastResult) — dropped
      // here, a warn-policy unconfirmed-build pass would render identically to a confirmed one on
      // exactly the path that actually fires for a real, successful run (see ReattachResult's own
      // comment on why this field exists on 'resolved' at all).
      else if (r.status === 'resolved') setPhase({ kind: 'result', outcome: r.outcome, unverified: r.unverified });
      else setPhase({ kind: 'idle' });
    }).catch(() => { if (live) setPhase({ kind: 'idle' }); });
    return () => { live = false; };
    // Only ever re-checked on mount — this is a one-shot "was something already running"
    // question, not something to poll (see run.ts's "no polling while a run is in flight" rule).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Back to 'idle', the ONLY phase that renders a start affordance (final review, Critical 2).
   *
   *  Without this, a served result was terminal: the persisted mailbox is deliberately never
   *  cleared by being read (see bench/service.ts's reattachWithLastResult for why that idempotence
   *  is right), so re-entering this screen re-read the same result forever and the start button —
   *  which only renders from 'idle' — was gone for good. One successful run permanently ended
   *  benchmarking for that game, and the hardware acceptance gate for repeat runs could not be
   *  executed at all.
   *
   *  Deliberately returns to 'idle' rather than starting a run directly: 'idle' is where the
   *  screen explains that Loadkit's own window closes for the duration of the capture, and a
   *  second run deserves that warning exactly as much as the first did.
   *
   *  The dismiss IPC is fire-and-forget, and the phase change does not wait on it: the mailbox is
   *  a convenience for redisplay, not the source of truth for whether a run may start (start()
   *  re-checks reattach() at the trust boundary and overwrites the slot itself). Optional-called
   *  because a renderer can outlive a preload from an older build. */
  function dismissAndReset() {
    const api = window.loadkit?.benchmark;
    if (api?.dismissResult) void api.dismissResult(target.gameSlug).catch(() => {});
    setPhase({ kind: 'idle' });
  }

  function start() {
    if (!window.loadkit?.benchmark) return;
    setPhase({ kind: 'starting' });
    window.loadkit.benchmark.start(target.gameSlug).then((r) => {
      if (r.status === 'no-target') setPhase({ kind: 'no-target' });
      else if (r.status === 'not-permitted') setPhase({ kind: 'not-permitted' });
      else if (r.status === 'in-progress') setPhase({ kind: 'in-progress' });
      else if (r.status === 'refused') setPhase({ kind: 'refused', detail: r.detail });
      else setPhase({ kind: 'result', outcome: r.outcome, unverified: r.unverified });
    }).catch(() => {
      // A real run destroys and recreates Loadkit's own window mid-flight (see run.ts's module
      // header) — THIS renderer instance is torn down before the IPC promise could ever settle,
      // so a rejection here only happens for a genuinely unexpected failure, never for the
      // ordinary "the benchmark is running" case.
      setPhase({ kind: 'error', message: 'Something went wrong starting the benchmark.' });
    });
  }

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="reading" className="max-w-2xl">
        <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Benchmark</h1>
        <p className="mt-2 text-[0.9em] text-muted">{gameName}</p>

        <div className="mt-6">
          {phase.kind === 'checking' ? <p className="text-[0.9em] text-muted">Checking for a run already in progress…</p> : null}

          {phase.kind === 'in-progress' ? (
            <p className="text-[0.9em] text-muted">
              A benchmark is already running. Wait for it to finish before starting another.
            </p>
          ) : null}

          {phase.kind === 'not-permitted' ? (
            <RefusedView detail="Benchmarking is not permitted on this account." />
          ) : null}

          {phase.kind === 'no-target' ? (
            <RefusedView detail="No benchmark is published for this game anymore." />
          ) : null}

          {phase.kind === 'error' ? <RefusedView detail={phase.message} /> : null}

          {phase.kind === 'refused' ? <RefusedView detail={phase.detail} /> : null}

          {phase.kind === 'idle' ? (
            <>
              <p className="text-[0.9em] text-muted">
                Starting a benchmark closes Loadkit&apos;s own window for the duration of the
                capture — a live launcher UI would otherwise compete for the same GPU/CPU budget
                being measured. Loadkit reopens automatically once the run finishes.
              </p>
              <div className="mt-5">
                <StartButton label="Start Benchmark" onPress={start} />
              </div>
            </>
          ) : null}

          {phase.kind === 'starting' ? (
            <p className="text-[0.9em] text-muted">
              Starting the benchmark — your screen will go dark for a few minutes while it
              captures. Do not close Loadkit.
            </p>
          ) : null}

          {phase.kind === 'result' ? (
            <>
              <ResultView outcome={phase.outcome} unverified={phase.unverified} />
              {/* The way back to a startable state — see dismissAndReset. A result with no way
                  past it is a dead end, not a result. */}
              <div className="mt-5">
                <StartButton label="Run again" onPress={dismissAndReset} />
              </div>
            </>
          ) : null}
        </div>

        <BackButton onPress={onBack} />
      </Screen>
    </FocusProvider>
  );
}
