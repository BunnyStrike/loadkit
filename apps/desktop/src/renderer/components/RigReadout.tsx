import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { RigReadoutCard, type ReadoutState } from '@novalite/rig-ui';
import type { RigResult, RigResultsResponse } from '@shared/bench-types';
import { useRigResults } from '../lib/useRigResults';

// The card itself (verdict bands, stats, caveats, provenance line) is the design system's shared
// RigReadoutCard from @novalite/rig-ui, the same one CouchRig renders. What stays here is what's
// LoadKit-only: fetching this machine's results over IPC, turning rigbench's settings map into a
// line, and the controller-focusable "Benchmark on this rig" button (Press Play's entry point).

export { verdictFor } from '@novalite/rig-ui';

/** "High · 2560×1440 · FSR Quality" from whatever keys the recipe wrote into the manifest. */
export function settingsSummary(settings: Record<string, string>): string {
  const upscaler = [settings.upscaler, settings.upscaler_quality].filter(Boolean).join(' ');
  return [settings.preset, settings.resolution?.replace('x', '×'), upscaler]
    .filter((s) => s && s.toLowerCase() !== 'off' && s.toLowerCase() !== 'none')
    .join(' · ');
}

/** A results answer as the shared card's state. Exported for Home's banner, which shows the
 *  same readout in its compact form. */
export function toReadoutState(res: RigResultsResponse | null): ReadoutState {
  if (res === null) return { kind: 'loading' };
  if (res.status === 'no-target') return { kind: 'untested', message: 'Loadkit can’t benchmark this game yet.' };
  if (res.status === 'unavailable') return { kind: 'unavailable', message: 'Couldn’t check for benchmark results right now.' };
  if (res.status === 'none') return { kind: 'untested', message: 'Not benchmarked on this machine yet.', rejected: res.rejected };
  const r: RigResult = res.result;
  return {
    kind: 'measured',
    measurement: {
      fpsAvg: r.fpsAvg,
      fps1Low: r.fps1Low,
      frametimeP50Ms: r.frametimeP50Ms,
      frameCapHz: r.frameCapHz,
      passes: r.passes,
      settings: settingsSummary(r.settings),
      date: new Date(r.measuredAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
      provenance: 'Sealed rigbench run',
      hash: r.bundleHash,
      rejected: r.rejected,
    },
  };
}

/** Its own component so the focusable exists only while the button does (the node-less
 *  focusable class of bug GameDetails.tsx's PlayButton note describes). */
function RunButton({ onPress, again = false }: { onPress: () => void; again?: boolean }) {
  const { ref, focused } = useFocusable({ focusKey: RUN_BENCHMARK_FOCUS_KEY, onEnterPress: onPress });
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} type="button" data-focusable="true" onClick={onPress}
      className={again
        ? `focus-ring flex items-center gap-2 self-start rounded-sm2 border border-line-strong bg-s3 px-3.5 py-2 text-[0.85em] font-medium text-fg transition-colors hover:bg-s4 ${focused ? 'is-focused' : ''}`
        : `focus-ring flex w-full items-center justify-center gap-2.5 rounded-sm2 border border-line-strong bg-s3 px-4 py-3 text-[0.95em] font-semibold text-fg transition-colors hover:bg-s4 ${focused ? 'is-focused' : ''}`}>
      <Gauge className="text-accent" />
      {again ? 'Run again' : 'Benchmark on this rig'}
    </button>
  );
}

function Gauge({ className }: { className?: string }) {
  return (
    <svg width="1.2em" height="1.2em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d="M3.34 19a10 10 0 1 1 17.32 0" /><path d="m12 14 4-4" />
    </svg>
  );
}

export const RUN_BENCHMARK_FOCUS_KEY = 'game-details::rig-readout::run';

/**
 * "On this rig": how this game runs on this machine, from its own sealed rigbench bundles
 * (main/bench/results.ts, window.loadkit.benchmark.results).
 *
 * When there is no result and a live benchmark exists, the card says the game is benchmark ready
 * and offers Press Play: one press to its confirm sheet. With a result, it offers Run again (same
 * sheet) under the numbers. `onRunBenchmark` is passed only when the
 * caller can actually start one (GameDetails passes none on macOS, which has no rigbench build);
 * without it, or without a live target, there is no badge and no button. A dead button is a worse
 * lie than none, and "ready" would be one too.
 */
export function RigReadout({ gameSlug, onRunBenchmark }: { gameSlug: string; onRunBenchmark?: () => void }) {
  const res = useRigResults(gameSlug);
  const canRun = res?.status === 'none' && res.runnable && onRunBenchmark;
  const canRunAgain = res?.status === 'ok' && res.runnable === true && onRunBenchmark;
  return (
    <RigReadoutCard title="On this rig" state={toReadoutState(res)}
      action={canRunAgain ? <RunButton again onPress={onRunBenchmark} /> : canRun ? (
        <div className="flex flex-col gap-3">
          <p className="flex items-start gap-2.5 rounded-sm2 bg-accent-soft px-3 py-2.5 text-[0.82em] leading-snug text-fg-2">
            <Gauge className="mt-px shrink-0 text-accent" />
            <span><span className="font-semibold text-accent">Benchmark ready.</span> Loadkit has a benchmark for this game. It checks this rig before anything runs.</span>
          </p>
          <RunButton onPress={onRunBenchmark} />
        </div>
      ) : undefined} />
  );
}
