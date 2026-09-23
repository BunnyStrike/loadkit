import { useEffect, useState } from 'react';
import { apiGet } from '../api/client';
import { RunSummary } from '../api/schemas';
import { ProvenanceBadge } from '../components/Provenance';
import { ErrorState, EmptyState } from '../components/States';

/**
 * The 1% low, or "n/a" when the run does not have one. An aggregate-only
 * capture's fps_1pct_low is zero-filled (internal/metrics: Metrics.Aggregate),
 * and printing that as "0.00" reads as "the game dropped to zero fps". The
 * rule across the Rig apps is that a figure the source doesn't have reads
 * "n/a", never 0.
 *
 * A zero is also treated as unmeasured when the flag says nothing (an older
 * server that predates it) or even says false: a measured 1% low is
 * 1000/mean(slowest frametimes), so an exact 0 only ever means "no frames to
 * measure", never a real figure.
 */
function lowCell(r: RunSummary) {
  if (r.aggregate) {
    return (
      <span className="text-muted" title="Aggregate-only capture: the source reported an average, not per-frame times, so there is no 1% low.">
        n/a
      </span>
    );
  }
  if (r.fps_1pct_low === 0) {
    return (
      <span className="text-muted" title="Not measured: this run has no 1% low figure.">
        n/a
      </span>
    );
  }
  return r.fps_1pct_low.toFixed(2);
}

export function Results() {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGet('/api/runs', RunSummary.array()).then(setRuns).catch((e) => setError(e.message));
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!runs) return <EmptyState message="Loading runs…" />;
  if (runs.length === 0) {
    return <EmptyState message="No indexed runs. Seal a bundle, then run `rigbench index`." />;
  }

  return (
    <div className="relative overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="text-left text-muted">
          <tr><th>Run</th><th>Workload</th><th>Pass</th><th>fps avg</th><th>1% low</th><th>Evidence</th></tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.run_id} data-testid={`run-${r.run_id}`} className="border-t border-line">
              <td className="py-2"><code className="text-xs">{r.run_id.slice(0, 28)}</code></td>
              <td>{r.workload}</td>
              <td>{r.pass}</td>
              <td>
                {r.fps_avg.toFixed(2)}
                {/* A capped run is not measuring the hardware. The rule is
                    "frame-cap prominent, not buried", so it sits beside the
                    number it qualifies, not in a tooltip or a detail page. */}
                {r.frame_cap_hz != null && (
                  <span className="ml-2 rounded-full border border-caveat/50 bg-caveat/10 px-2 py-0.5 text-xs text-caveat">
                    capped {r.frame_cap_hz}Hz
                  </span>
                )}
              </td>
              <td>{lowCell(r)}</td>
              <td><ProvenanceBadge run={r} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
