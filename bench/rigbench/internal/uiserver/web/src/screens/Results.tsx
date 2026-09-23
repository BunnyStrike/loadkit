import { useEffect, useState } from 'react';
import { apiGet } from '../api/client';
import { RunSummary } from '../api/schemas';
import { ProvenanceBadge } from '../components/Provenance';
import { ErrorState, EmptyState } from '../components/States';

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
              <td>{r.fps_1pct_low.toFixed(2)}</td>
              <td><ProvenanceBadge run={r} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
