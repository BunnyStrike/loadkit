import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { RigResult, RigResultsResponse } from '@shared/bench-types';

/** The bar's full scale. 144 covers the common high-refresh panels without flattening a 60 fps
 *  result into a sliver. */
const SCALE_FPS = 144;
/** Below this many sealed passes a result is indicative, not verified: couchrig's provenance
 *  gate and Benchmark.tsx's AUTHORITATIVE_PASS_COUNT use the same number. */
const AUTHORITATIVE_PASSES = 3;

type Verdict = { label: string; tone: 'great' | 'playable' | 'rough' | 'untested' };

/** The verdict bands the design system shares with CouchRig, so "Great" means the same thing
 *  in both apps: 60+ fps average, 30 to 60, under 30. */
export function verdictFor(fpsAvg: number): Verdict {
  if (fpsAvg >= 60) return { label: 'Great', tone: 'great' };
  if (fpsAvg >= 30) return { label: 'Playable', tone: 'playable' };
  return { label: 'Rough', tone: 'rough' };
}

const TONE: Record<Verdict['tone'], { chip: string; dot: string; bar: string }> = {
  great: { chip: 'bg-great/12 text-great', dot: 'bg-great', bar: 'bg-great' },
  playable: { chip: 'bg-playable/12 text-playable', dot: 'bg-playable', bar: 'bg-playable' },
  rough: { chip: 'bg-rough/12 text-rough', dot: 'bg-rough', bar: 'bg-rough' },
  untested: { chip: 'border border-dashed border-line-strong text-muted', dot: 'border border-muted', bar: '' },
};

function VerdictChip({ verdict }: { verdict: Verdict }) {
  const t = TONE[verdict.tone];
  return (
    <span data-testid="rig-verdict" className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[0.72em] ${t.chip}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${t.dot}`} />
      {verdict.label}
    </span>
  );
}

/** "High · 2560×1440 · FSR Quality" from whatever keys the recipe wrote into the manifest. */
export function settingsSummary(settings: Record<string, string>): string {
  const upscaler = [settings.upscaler, settings.upscaler_quality].filter(Boolean).join(' ');
  return [settings.preset, settings.resolution?.replace('x', '×'), upscaler]
    .filter((s) => s && s.toLowerCase() !== 'off' && s.toLowerCase() !== 'none')
    .join(' · ');
}

const shortHash = (h: string) => (h.length > 12 ? `${h.slice(0, 4)}…${h.slice(-3)}` : h);
const fmt = (n: number) => (n >= 100 ? Math.round(n).toString() : n.toFixed(n >= 10 ? 0 : 1));

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="font-mono text-[1.9em] font-medium leading-none text-fg">{value}</div>
      <div className="mt-1.5 text-[0.72em] text-muted">{label}</div>
    </div>
  );
}

function Measured({ result }: { result: RigResult }) {
  const verdict = verdictFor(result.fpsAvg);
  const date = new Date(result.measuredAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const settings = settingsSummary(result.settings);
  return (
    <>
      <Header verdict={verdict} />
      <div className="grid grid-cols-3 gap-3">
        <Stat value={fmt(result.fpsAvg)} label="avg fps" />
        <Stat value={result.fps1Low === null ? 'n/a' : fmt(result.fps1Low)} label="1% low" />
        <Stat value={result.frametimeP50Ms === null ? 'n/a' : result.frametimeP50Ms.toFixed(1)} label="ms frametime" />
      </div>
      <div>
        <div className="relative h-2 rounded-full bg-s3" role="img"
          aria-label={`${fmt(result.fpsAvg)} fps average on a scale to ${SCALE_FPS}`}>
          <div className={`absolute inset-y-0 left-0 rounded-full ${TONE[verdict.tone].bar}`}
            style={{ width: `${Math.min(result.fpsAvg / SCALE_FPS, 1) * 100}%` }} />
          {result.fps1Low !== null ? (
            <div aria-hidden className="absolute -top-1 h-4 w-0.5 rounded-full bg-fg"
              style={{ left: `${Math.min(result.fps1Low / SCALE_FPS, 1) * 100}%` }} />
          ) : null}
        </div>
        <div aria-hidden className="mt-1.5 flex justify-between font-mono text-[0.62em] text-faint">
          <span>0</span><span>30</span><span>60</span><span>90</span><span>120</span><span>{SCALE_FPS}</span>
        </div>
      </div>
      {/* Caveats sit next to the numbers they qualify, never behind a tooltip. */}
      {result.frameCapHz !== null ? (
        <p className="text-[0.76em] text-playable">Capped at {Math.round(result.frameCapHz)} Hz, so this measures the cap, not the rig.</p>
      ) : null}
      {result.passes < AUTHORITATIVE_PASSES ? (
        <p className="text-[0.76em] text-muted">
          {result.passes} {result.passes === 1 ? 'pass' : 'passes'}. It takes {AUTHORITATIVE_PASSES} before a result counts as verified.
        </p>
      ) : null}
      <Rejected count={result.rejected} />
      {/* Settings get their own line: in the side rail one combined line truncated away the date
          and hash, which are the parts that make the number checkable. */}
      <div className="flex flex-col gap-1 border-t border-line pt-3 font-mono text-[0.68em] text-muted">
        {settings ? <div className="text-fg-2">{settings}</div> : null}
        <div className="flex items-center gap-2">
          <ShieldIcon />
          <span>Sealed rigbench run · {date} · {shortHash(result.bundleHash)}</span>
        </div>
      </div>
    </>
  );
}

function Rejected({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p className="text-[0.76em] text-rough">
      {count} {count === 1 ? 'run' : 'runs'} failed an integrity check and {count === 1 ? 'was' : 'were'} left out.
    </p>
  );
}

function Header({ verdict }: { verdict: Verdict }) {
  return (
    <div className="flex items-center justify-between">
      <h2 id="rig-readout-title" className="font-mono text-[0.68em] font-medium uppercase tracking-[0.14em] text-muted">On this rig</h2>
      <VerdictChip verdict={verdict} />
    </div>
  );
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

function ShieldIcon() {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

/**
 * "On this rig": how this game runs on this machine, from its own sealed rigbench bundles
 * (main/bench/results.ts). This is the Rig design language's readout: its verdict bands and
 * provenance line are the ones CouchRig's numbers should use too, so a result reads the same
 * in both apps.
 *
 * Every state says what it knows. Measured shows medians of the newest settings group with the
 * caveats that qualify them (frame cap, pass count, integrity rejections) and where they came
 * from. Unmeasured says so rather than implying a result. A game with no published benchmark
 * says LoadKit can't measure it yet.
 */
export function RigReadout({ gameSlug, onRunBenchmark }: { gameSlug: string; onRunBenchmark?: () => void }) {
  const [fetched, setFetched] = useState<RigResultsResponse | null>(null);
  // No bridge (an older preload, or a test without one) reads as "no result", decided at render
  // time rather than by a setState inside the effect.
  const hasApi = Boolean(window.loadkit?.benchmark?.results);
  const res: RigResultsResponse | null = hasApi ? fetched : { status: 'none', rejected: 0 };
  useEffect(() => {
    let live = true;
    const api = window.loadkit?.benchmark?.results;
    if (!api) return;
    api(gameSlug)
      .then((r) => { if (live) setFetched(r); })
      .catch(() => { if (live) setFetched({ status: 'none', rejected: 0 }); });
    return () => { live = false; };
  }, [gameSlug]);

  const untested: Verdict = { label: 'Untested', tone: 'untested' };
  return (
    <aside aria-labelledby="rig-readout-title" data-testid="rig-readout"
      className="flex flex-col gap-4 rounded-tile border border-line bg-s1 p-5">
      {res === null ? (
        <>
          <Header verdict={untested} />
          <div className="skeleton h-16 rounded-sm2" />
        </>
      ) : res.status === 'ok' ? (
        <Measured result={res.result} />
      ) : res.status === 'none' ? (
        <>
          <Header verdict={untested} />
          <p className="text-[0.85em] text-fg-2">Not benchmarked on this machine yet.</p>
          {/* Offered only when the caller can actually start one (see GameDetails: never on
              macOS, which has no rigbench build). A dead button is a worse lie than none. */}
          <Rejected count={res.rejected} />
          {onRunBenchmark ? <RunButton onPress={onRunBenchmark} /> : null}
        </>
      ) : (
        <>
          <Header verdict={untested} />
          <p className="text-[0.85em] text-fg-2">LoadKit can&rsquo;t benchmark this game yet.</p>
        </>
      )}
    </aside>
  );
}
