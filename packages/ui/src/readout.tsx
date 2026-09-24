import type { ReactNode } from "react";

/**
 * The Rig design language's benchmark readout, shared by LoadKit ("On this rig") and CouchRig
 * ("On <device>"). Presentational only: no data fetching, no controller focus, no date or
 * locale formatting. Each app turns its own data into a `ReadoutMeasurement` and passes any
 * app-specific control (LoadKit's controller-focusable "Benchmark on this rig" / "Run again") in
 * as `action`, shown under an untested message or under the measured numbers.
 * That keeps it renderable as a React Server Component on CouchRig and inside Electron alike.
 *
 * Styled only with `rig-*` tokens (see theme.css), which each app maps onto its own face.
 *
 * Honesty rules it enforces for every caller:
 * - a figure the source doesn't have reads "n/a" (or its stat is left out), never 0;
 * - caveats (frame cap, too few passes, rejected runs) sit next to the numbers they qualify;
 * - every measured number carries a provenance line saying what produced it and when.
 */

export type VerdictTone = "great" | "playable" | "rough" | "untested" | "capped";
export interface Verdict {
  label: string;
  tone: VerdictTone;
}

/** The shared verdict bands, so "Great" means the same thing in both apps: a 60+ fps average,
 *  30 to 60, under 30. */
export function verdictFor(fpsAvg: number): Verdict {
  if (fpsAvg >= 60) return { label: "Great", tone: "great" };
  if (fpsAvg >= 30) return { label: "Playable", tone: "playable" };
  return { label: "Rough", tone: "rough" };
}

/** Below this many passes a result is indicative, not verified. CouchRig's publish gate
 *  (lib/perf/provenance.ts MIN_PASSES) and LoadKit's Benchmark screen use the same number. */
export const AUTHORITATIVE_PASSES = 3;

/** The bar's full scale: covers common high-refresh panels without flattening 60 fps. */
const SCALE_FPS = 144;

export interface ReadoutMeasurement {
  fpsAvg: number;
  /** null when the source recorded it but it isn't usable (shown as "n/a"). */
  fps1Low: number | null;
  /** Leave undefined when the source never records it: the stat is left out entirely. null
   *  means recorded-but-unusable and reads "n/a". */
  frametimeP50Ms?: number | null;
  frameCapHz?: number | null;
  passes: number;
  /** Pre-formatted, e.g. "High · 2560×1440 · FSR Quality". Empty hides the line. */
  settings: string;
  /** Pre-formatted by the caller, which owns locale and server/client concerns. */
  date: string;
  /** What produced the numbers, e.g. "Sealed rigbench run". */
  provenance: string;
  /** Full hash; shown shortened, with the full value in the tooltip. */
  hash?: string | null;
  /** Optional link after the provenance line, e.g. to the raw bundle. */
  provenanceLink?: { href: string; label: string };
  /** Runs left out because they failed an integrity check. */
  rejected?: number;
}

export type ReadoutState =
  | { kind: "loading" }
  | { kind: "measured"; measurement: ReadoutMeasurement }
  | { kind: "untested"; message: string; rejected?: number }
  /** Couldn't find out (e.g. offline with nothing remembered). Distinct from untested: saying
   *  "Untested" here could be false. */
  | { kind: "unavailable"; message: string };

const TONE: Record<VerdictTone, { chip: string; dot: string; bar: string }> = {
  great: { chip: "bg-rig-great/12 text-rig-great", dot: "bg-rig-great", bar: "bg-rig-great" },
  playable: { chip: "bg-rig-playable/12 text-rig-playable", dot: "bg-rig-playable", bar: "bg-rig-playable" },
  rough: { chip: "bg-rig-rough/12 text-rig-rough", dot: "bg-rig-rough", bar: "bg-rig-rough" },
  untested: { chip: "border border-dashed border-rig-line text-rig-muted", dot: "border border-rig-muted", bar: "" },
  capped: { chip: "bg-rig-track text-rig-fg-2", dot: "bg-rig-muted", bar: "bg-rig-muted" },
};

const UNTESTED: Verdict = { label: "Untested", tone: "untested" };
const UNKNOWN: Verdict = { label: "Unknown", tone: "untested" };
/** A capped result measures the display, not the rig: neutral, never Great/Playable/Rough. */
export const CAPPED: Verdict = { label: "Capped", tone: "capped" };

export const formatFps = (n: number) => (n >= 100 ? Math.round(n).toString() : n.toFixed(n >= 10 ? 0 : 1));
export const shortHash = (h: string) => (h.length > 12 ? `${h.slice(0, 4)}…${h.slice(-3)}` : h);

/** The verdict as a small chip: a coloured dot and "Great" / "Playable" / "Rough" / "Untested".
 *  Only put one next to a measured number (see isMeasuredSource in sources.tsx). */
export function VerdictChip({ verdict }: { verdict: Verdict }) {
  const t = TONE[verdict.tone];
  return (
    <span data-testid="rig-verdict"
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[0.72em] ${t.chip}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${t.dot}`} />
      {verdict.label}
    </span>
  );
}

function Header({ title, verdict, level }: { title: string; verdict: Verdict; level: 2 | 3 }) {
  const Heading = level === 3 ? "h3" : "h2";
  return (
    <div className="flex items-center justify-between gap-3">
      <Heading className="min-w-0 truncate font-mono text-[0.68em] font-medium uppercase tracking-[0.14em] text-rig-muted">
        {title}
      </Heading>
      <VerdictChip verdict={verdict} />
    </div>
  );
}

type Fmt = (n: number) => string;

function Stat({ value, label, prefix }: { value: string; label: string; prefix?: string }) {
  return (
    <div>
      {prefix ? <div className="text-[0.72em] text-rig-muted">{prefix}</div> : null}
      <div className="font-mono text-[1.9em] font-medium leading-none text-rig-fg">{value}</div>
      <div className="mt-1.5 text-[0.72em] text-rig-muted">{label}</div>
    </div>
  );
}

function Rejected({ count }: { count: number | undefined }) {
  if (!count) return null;
  return (
    <p className="text-[0.76em] text-rig-rough">
      {count} {count === 1 ? "run" : "runs"} failed an integrity check and {count === 1 ? "was" : "were"} left out.
    </p>
  );
}

function ShieldIcon() {
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

function Measured({ m, title, level, fmt, compact }: { m: ReadoutMeasurement; title: string; level: 2 | 3; fmt: Fmt; compact: boolean }) {
  const capped = m.frameCapHz != null;
  const verdict = capped ? CAPPED : verdictFor(m.fpsAvg);
  const hasFrametime = !compact && m.frametimeP50Ms !== undefined;
  return (
    <>
      <Header title={title} verdict={verdict} level={level} />
      <div className={`grid gap-3 ${hasFrametime ? "grid-cols-3" : "grid-cols-2"}`}>
        <Stat value={fmt(m.fpsAvg)} label={capped ? "fps" : "avg fps"} prefix={capped ? "at least" : undefined} />
        <Stat value={m.fps1Low === null ? "n/a" : fmt(m.fps1Low)} label="1% low" />
        {hasFrametime ? (
          <Stat value={m.frametimeP50Ms == null ? "n/a" : m.frametimeP50Ms.toFixed(1)} label="ms frametime" />
        ) : null}
      </div>
      {compact ? null : <div>
        <div className="relative h-2 rounded-full bg-rig-track" role="img"
          aria-label={capped ? `at least ${fmt(m.fpsAvg)} fps (capped) on a scale to ${SCALE_FPS}` : `${fmt(m.fpsAvg)} fps average on a scale to ${SCALE_FPS}`}>
          <div className={`absolute inset-y-0 left-0 rounded-full ${TONE[verdict.tone].bar}`}
            style={{ width: `${Math.min(m.fpsAvg / SCALE_FPS, 1) * 100}%` }} />
          {m.fps1Low !== null ? (
            <div aria-hidden="true" className="absolute -top-1 h-4 w-0.5 rounded-full bg-rig-fg"
              style={{ left: `${Math.min(m.fps1Low / SCALE_FPS, 1) * 100}%` }} />
          ) : null}
        </div>
        <div aria-hidden="true" className="mt-1.5 flex justify-between font-mono text-[0.62em] text-rig-faint">
          <span>0</span><span>30</span><span>60</span><span>90</span><span>120</span><span>{SCALE_FPS}</span>
        </div>
      </div>}
      {capped ? (
        <p className="text-[0.76em] text-rig-playable">
          Capped at {Math.round(m.frameCapHz as number)} Hz: this measures the display, not the rig.
        </p>
      ) : null}
      {m.passes < AUTHORITATIVE_PASSES ? (
        <p className="text-[0.76em] text-rig-muted">
          {m.passes} {m.passes === 1 ? "pass" : "passes"}. It takes {AUTHORITATIVE_PASSES} before a result counts as verified.
        </p>
      ) : null}
      <Rejected count={m.rejected} />
      {/* Settings get their own line: in a narrow rail one combined line truncated away the
          date and hash, which are the parts that make the number checkable. */}
      <div className="flex flex-col gap-1 border-t border-rig-line pt-3 font-mono text-[0.68em] text-rig-muted">
        {m.settings && !compact ? <div className="text-rig-fg-2">{m.settings}</div> : null}
        <div className="flex items-center gap-2">
          <ShieldIcon />
          <span>
            {m.provenance} · {m.date}
            {m.hash ? <> · <span title={m.hash}>{shortHash(m.hash)}</span></> : null}
          </span>
        </div>
        {m.provenanceLink && !compact ? (
          <a href={m.provenanceLink.href} className="self-start text-rig-fg-2 underline underline-offset-2">
            {m.provenanceLink.label}
          </a>
        ) : null}
      </div>
    </>
  );
}

export function RigReadoutCard({ title, state, action, headingLevel = 2, className = "", formatFps: fmt = formatFps, variant = "full" }: {
  /** "On this rig", "On Steam Deck OLED" … */
  title: string;
  state: ReadoutState;
  /** How the app formats fps elsewhere, so the card and the tables beside it show the same
   *  number for the same measurement. Defaults to whole numbers at 10 fps and up. */
  formatFps?: Fmt;
  /** compact: average and 1% low only, no bar, settings or link, for tight spots such as a
   *  banner. Caveats and the provenance line stay: a number never loses what qualifies it. */
  variant?: "full" | "compact";
  /** An app-specific control shown in the untested state (e.g. start a benchmark). */
  action?: ReactNode;
  headingLevel?: 2 | 3;
  className?: string;
}) {
  return (
    <section aria-label={title} data-testid="rig-readout"
      className={`flex flex-col gap-4 rounded-xl border border-rig-line bg-rig-panel p-5 ${className}`}>
      {state.kind === "loading" ? (
        <>
          <Header title={title} verdict={UNTESTED} level={headingLevel} />
          <div className="h-16 animate-pulse rounded-md bg-rig-track" />
        </>
      ) : state.kind === "measured" ? (
        <>
          <Measured m={state.measurement} title={title} level={headingLevel} fmt={fmt} compact={variant === "compact"} />
          {action}
        </>
      ) : state.kind === "unavailable" ? (
        <>
          <Header title={title} verdict={UNKNOWN} level={headingLevel} />
          <p className="text-[0.85em] text-rig-fg-2">{state.message}</p>
        </>
      ) : (
        <>
          <Header title={title} verdict={UNTESTED} level={headingLevel} />
          <p className="text-[0.85em] text-rig-fg-2">{state.message}</p>
          <Rejected count={state.rejected} />
          {action}
        </>
      )}
    </section>
  );
}
