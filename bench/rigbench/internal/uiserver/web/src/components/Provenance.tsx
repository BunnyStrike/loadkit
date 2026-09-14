import type { RunSummary } from '../api/schemas';

/**
 * Renders a run's evidence next to its numbers. This component exists so the
 * project's core rule - no number without a bundle hash - is structural in the
 * UI rather than a thing each screen remembers to do.
 *
 * capture_source is NOT decoration either: "benchmark" (the game's own
 * benchmark wrote the data) is materially stronger evidence than "imported"
 * (a hand-captured log), and an operator comparing two numbers needs to see
 * which is which.
 */
export function ProvenanceBadge({ run }: { run: RunSummary }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <span className="rounded border border-line px-1.5 py-0.5 uppercase tracking-wide">
        {run.capture_source}
      </span>
      <code className="text-muted" title={run.bundle_hash}>
        {run.bundle_hash.slice(0, 12)}
      </code>
    </span>
  );
}
