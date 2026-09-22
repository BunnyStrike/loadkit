import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { RigReadoutCard, type ReadoutState } from '@novalite/rig-ui';
import type { RigResult, RigResultsResponse } from '@shared/bench-types';

// The card itself (verdict bands, stats, caveats, provenance line) is the design system's shared
// RigReadoutCard from @novalite/rig-ui, the same one CouchRig renders. What stays here is what's
// LoadKit-only: fetching this machine's results over IPC, turning rigbench's settings map into a
// line, and the controller-focusable "Run a benchmark" button.

export { verdictFor } from '@novalite/rig-ui';

/** "High · 2560×1440 · FSR Quality" from whatever keys the recipe wrote into the manifest. */
export function settingsSummary(settings: Record<string, string>): string {
  const upscaler = [settings.upscaler, settings.upscaler_quality].filter(Boolean).join(' ');
  return [settings.preset, settings.resolution?.replace('x', '×'), upscaler]
    .filter((s) => s && s.toLowerCase() !== 'off' && s.toLowerCase() !== 'none')
    .join(' · ');
}

function toState(res: RigResultsResponse | null): ReadoutState {
  if (res === null) return { kind: 'loading' };
  if (res.status === 'no-target') return { kind: 'untested', message: 'LoadKit can’t benchmark this game yet.' };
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
function RunButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: 'game-details::rig-readout::run', onEnterPress: onPress });
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} type="button" data-focusable="true" onClick={onPress}
      className={`focus-ring self-start rounded-sm2 border border-line-strong bg-s3 px-4 py-2 text-[0.85em] font-medium text-fg transition-colors hover:bg-s4 ${focused ? 'is-focused' : ''}`}>
      Run a benchmark
    </button>
  );
}

/**
 * "On this rig": how this game runs on this machine, from its own sealed rigbench bundles
 * (main/bench/results.ts, window.loadkit.benchmark.results).
 *
 * `onRunBenchmark` is offered only when the caller can actually start one (GameDetails passes
 * none on macOS, which has no rigbench build). A dead button is a worse lie than none.
 */
export function RigReadout({ gameSlug, onRunBenchmark }: { gameSlug: string; onRunBenchmark?: () => void }) {
  // Stored WITH the slug it answers, so a component reused for another game never shows the
  // previous game's numbers while the new answer loads: misattributing measured evidence to the
  // wrong game is worse than showing nothing.
  const [fetched, setFetched] = useState<{ slug: string; res: RigResultsResponse } | null>(null);
  // No bridge (an older preload, or a test without one) reads as "couldn't check", decided at
  // render time rather than by a setState inside the effect.
  const hasApi = Boolean(window.loadkit?.benchmark?.results);
  const res: RigResultsResponse | null = !hasApi
    ? { status: 'unavailable' }
    : fetched?.slug === gameSlug ? fetched.res : null;
  useEffect(() => {
    let live = true;
    const api = window.loadkit?.benchmark?.results;
    if (!api) return;
    api(gameSlug)
      .then((r) => { if (live) setFetched({ slug: gameSlug, res: r }); })
      .catch(() => { if (live) setFetched({ slug: gameSlug, res: { status: 'unavailable' } }); });
    return () => { live = false; };
  }, [gameSlug]);

  // Only when a live target exists right now: otherwise the Benchmark tab has nothing to start.
  const canRun = res?.status === 'none' && res.runnable && onRunBenchmark;
  return (
    <RigReadoutCard title="On this rig" state={toState(res)}
      action={canRun ? <RunButton onPress={onRunBenchmark} /> : undefined} />
  );
}
