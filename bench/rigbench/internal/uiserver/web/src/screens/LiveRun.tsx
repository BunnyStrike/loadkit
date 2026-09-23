import { useEffect, useState } from 'react';
import { RunStatus } from '../api/schemas';
import { ErrorState, EmptyState } from '../components/States';

export function LiveRun({ runID }: { runID: string }) {
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!runID) return;
    const es = new EventSource(`/api/runs/${encodeURIComponent(runID)}/events`);

    es.onmessage = (e) => {
      // e.data can be genuinely malformed (not merely wrong-shape) - e.g. a
      // truncated write on the server side. JSON.parse throws a SyntaxError
      // in that case, and left uncaught it would escape onmessage entirely,
      // skipping BOTH the schema-failure branch below and the terminal
      // es.close() at the bottom. A malformed TERMINAL frame would then never
      // close the stream: the browser reconnects every ~3s and the server
      // opens another ssh + cat on the device under test, forever, for a run
      // that already finished - the exact cost this screen exists to
      // prevent. So a parse failure is handled identically to a schema
      // failure: error state, close, done.
      let raw: unknown;
      try {
        raw = JSON.parse(e.data);
      } catch {
        setError('received a malformed status frame');
        es.close();
        return;
      }

      const parsed = RunStatus.safeParse(raw);
      if (!parsed.success) {
        setError(`unexpected status shape: ${parsed.error.message}`);
        es.close();
        return;
      }
      // REPLACE, never append: events[] is cumulative - every frame carries
      // the whole history - so appending would duplicate everything each tick.
      setStatus(parsed.data);
      // A prior onerror (e.g. a transient network drop) may have set `error`,
      // but EventSource auto-reconnects on the same object per spec, and this
      // frame proves the stream is alive again. Clear it so the timeline
      // reappears instead of staying parked on a stale alert for the rest of
      // what may be a multi-hour run.
      setError(null);
      if (parsed.data.terminal) {
        // The stream ends cleanly at terminal, and a browser RECONNECTS on a
        // clean close. Each reconnect is another ssh + cat on the device under
        // test, forever, for a finished run. Closing is the client's job.
        es.close();
      }
    };
    // onerror fires on ANY dropped connection, not just a permanent one - the
    // browser keeps the same EventSource object and retries automatically, so
    // this is deliberately not fatal: it sets an error state for display, but
    // does not close the stream or give up. If the retry succeeds, the
    // onmessage branch above clears this error on the next good frame.
    es.onerror = () => setError('lost contact with the run stream');

    return () => es.close();
  }, [runID]);

  if (error) return <ErrorState message={error} />;
  if (!status) return <EmptyState message="Waiting for the first status frame…" />;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 text-sm">
        <code>{status.run_id}</code>
        <span className="rounded border border-line px-2 py-0.5">{status.phase}</span>
        {status.terminal && (
          <span className={status.ok ? 'text-success' : 'text-danger'}>
            {status.ok ? 'completed' : 'failed'}
          </span>
        )}
      </div>

      {/* A failed run's reason is the actionable part - show it, do not bury it. */}
      {status.terminal && !status.ok && status.error && <ErrorState message={status.error} />}

      <ol className="space-y-1 text-sm">
        {status.events.map((e, i) => (
          <li key={`${e.at}-${i}`} data-testid="event-row" className="flex gap-3 border-t border-line py-1">
            <code className="text-xs text-muted">{e.at.slice(11, 19)}</code>
            <span>{e.kind}</span>
            {e.detail && <span className="text-muted">{e.detail}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}
