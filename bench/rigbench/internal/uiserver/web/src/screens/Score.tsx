import { useState } from 'react';
import { apiGet, ApiFailure } from '../api/client';
import { Aggregate, ScoreEnvelope, parseAmbiguousPopulations } from '../api/schemas';
import { ErrorState, EmptyState } from '../components/States';

/**
 * A short bundle hash, rendered the same way ProvenanceBadge renders a run's:
 * first 12 characters of the sha256 digest, with the full hash on the title
 * so it can be copied out. Twelve is enough to look up a bundle in the corpus
 * by prefix and short enough that a whole pass list fits on one line.
 */
function HashList({ hashes }: { hashes: string[] }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {hashes.map((h) => (
        <code key={h} className="text-xs text-muted" title={h}>
          {h.slice(0, 12)}
        </code>
      ))}
    </span>
  );
}

/**
 * One workload's status, stated in full - but no more than the response can
 * prove. `valid` is not a decoration: score.ComputeAxes skips any aggregate
 * that is invalid on EITHER the device or the baseline side, so an invalid
 * row appears in `aggregates` having contributed NOTHING to the rig index
 * above it, and the operator has to be able to see that without reading the
 * scoring source. That half of the claim - "invalid means excluded" - holds
 * unconditionally, because it is decided entirely by this device's own
 * aggregate.
 *
 * The other half does NOT hold unconditionally. `agg` here is always the
 * DEVICE's aggregate: profile.Build (internal/profile/profile.go) computes
 * the baseline's aggregates into a local `baseAgg` map that is fed to
 * ComputeAxes and then discarded - it never lands on Profile.Aggregates, the
 * only aggregate map that scoreResponse serializes (internal/uiserver/runs.go).
 * So this response describes the baseline's aggregate for this workload not
 * at all. A valid device-side aggregate is therefore only ELIGIBLE to
 * contribute: ComputeAxes also requires the baseline's aggregate for this
 * workload to exist and be valid (`!ok || !d.Valid || !b.Valid` skips the
 * whole workload; raster_unusable on either side additionally drops just the
 * raster ratio, even when both aggregates are valid) - and this screen
 * cannot see any of that. Labelling a valid row "contributed" would assert a
 * fact half of which lives in data this response never carries - true only
 * on a self-baseline fixture, false the moment device and baseline diverge.
 * "eligible" is the word that matches the evidence actually in hand; serving
 * the baseline's aggregate validity so this can say "contributed" truthfully
 * is tracked as a follow-up in SESSION-STATE.md, not built here.
 */
function AggregateRow({ name, agg }: { name: string; agg: Aggregate }) {
  return (
    <tr data-testid={`aggregate-${name}`} className="border-t border-line align-top">
      <td className="py-2">{name}</td>
      <td>{agg.n_passes}</td>
      <td>
        {agg.valid ? (
          <span className="text-xs">eligible</span>
        ) : (
          // The reason comes from score.Aggregate.InvalidReason verbatim
          // ("pass with cache_warmed=false (<hash>)", "spread 12.3% exceeds
          // 5.0% band", ...). It names the exact gate that fired, which is the
          // only actionable part - so it is shown as-is, not summarised.
          <span className="text-xs text-danger">
            excluded — {agg.invalid_reason || 'no reason reported'}
          </span>
        )}
        {/* A frame cap is a compositor policy, not hardware. score.Aggregate
            keeps pacing and stutter (they stay trustworthy under a cap) but
            ComputeAxes drops this workload's FPS from the Raster axis, so the
            badge sits with the row whose throughput it disqualifies. Honesty
            rule: "frame-cap prominent, not buried". */}
        {agg.raster_unusable && (
          <span className="ml-2 rounded-full border border-caveat/50 bg-caveat/10 px-2 py-0.5 text-xs text-caveat">
            raster unusable{agg.frame_cap_hz != null ? ` — capped ${agg.frame_cap_hz}Hz` : ''}
          </span>
        )}
        {/* A multi-regime capture is the one flag on this row that decides
            nothing on its own: score.Aggregate sets it for operator
            visibility and ComputeAxes never reads it. The badge is the only
            place the response says so, and score.Aggregate's comment leaves
            discard-or-keep to the operator - who cannot decide without being
            told.

            "still counted" is appended only when the aggregate is VALID,
            because that is the only case where it is true. ComputeAxes skips
            an invalid aggregate outright, so on an invalid row the same
            words would claim a contribution that never happened - the
            reason it did not contribute is the invalid_reason already
            printed beside this badge. */}
        {agg.multi_regime && (
          <span className="ml-2 rounded-full border border-caveat/50 bg-caveat/10 px-2 py-0.5 text-xs text-caveat">
            multi-regime capture{agg.valid ? ' — still counted' : ''}
          </span>
        )}
      </td>
      <td>
        <HashList hashes={agg.bundle_hashes} />
        {/* The passes that are NOT in the list above, and why. n_passes and
            bundle_hashes describe only what contributed, so a quarantined
            pass is otherwise indistinguishable from one that was never
            captured - and those are two different operator situations. The
            spec's rule is that an exclusion is never silent; `score`'s JSON
            has always carried this, and until now the console dropped it.

            Each field is rendered defensively. The wire contract puts no
            minimum length on any of them (see ExcludedPass in schemas.ts), so
            an empty reason or source prints as a named gap rather than as
            trailing punctuation with nothing after it. The React key carries
            the index because nothing forbids the same hash appearing twice. */}
        {agg.excluded && agg.excluded.length > 0 && (
          <ul data-testid={`excluded-${name}`} className="mt-1 space-y-0.5 text-xs text-danger">
            {agg.excluded.map((e, i) => (
              <li key={`${e.bundle_hash}-${i}`}>
                excluded by quarantine{e.source ? ` (${e.source})` : ''}:{' '}
                <code title={e.bundle_hash}>{e.bundle_hash.slice(0, 12) || 'no hash reported'}</code>
                {' — '}
                {e.reason || 'no reason reported'}
              </li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  );
}

/**
 * unevidencedWorkloads names every aggregate that claims to be usable while
 * carrying no sealed bundle at all - `valid: true` with an empty
 * `bundle_hashes`.
 *
 * The zod schema deliberately allows an EMPTY hash list (see schemas.ts): a
 * workload whose every pass was quarantined reports zero hashes, and that is
 * the honest answer, not a corrupt response. What it never reports is zero
 * hashes together with `valid: true` - score.Aggregate_ sets an
 * InvalidReason ("no passes", or "no passes (all N excluded by quarantine)")
 * before it can.
 * So the combination is not a case this project has a display for; it means
 * the number and its evidence have come apart somewhere upstream, and the
 * rule is to fail toward "no number". Refusing the whole response - rather
 * than hiding the one row - is deliberate: the rig index above the table is
 * folded from these same aggregates, so an unevidenced one taints the
 * headline figure too, and rendering it while quietly dropping its row would
 * be the exact "fail toward a number" inversion.
 */
function unevidencedWorkloads(aggregates: Record<string, Aggregate>): string[] {
  return Object.keys(aggregates)
    .filter((w) => aggregates[w].valid && aggregates[w].bundle_hashes.length === 0)
    .sort();
}

/**
 * A 409 from /api/score names the workload and every comparable population
 * that survived its filter (see parseAmbiguousPopulations in
 * ../api/schemas). This renders the parsed intro and a real list - each
 * candidate its own `<li>` - instead of routing the raw message through
 * ErrorState: discrete elements let the operator (and tests) scan and query
 * each candidate on its own, rather than re-reading lines out of one block
 * of preformatted text. That is what lets the operator see WHAT differs
 * between the candidates to know which `settings:` constraint pins the one
 * they mean. It only falls back to the plain state if the message did not
 * parse (defensive: see parseAmbiguousPopulations's null case).
 */
function AmbiguousPopulationState({ message }: { message: string }) {
  const parsed = parseAmbiguousPopulations(message);
  if (!parsed) return <ErrorState message={message} />;
  return (
    <div role="alert" data-testid="score-ambiguous" className="rounded border border-line bg-surface p-4 text-sm">
      <p>{parsed.intro}</p>
      <ul className="mt-2 list-disc space-y-0.5 pl-5">
        {parsed.populations.map((line, i) => <li key={i}>{line}</li>)}
      </ul>
      {/* ?workload= is NOT a way out of this: it supplies a bare workload id
          with no settings/cache_warmed/primed constraint, so it hits the
          same ambiguity (see handleScore in internal/uiserver/runs.go). The
          only way to narrow the corpus is a plan file naming one of the
          candidates above under this workload's settings:. */}
      <p className="mt-2 text-xs text-muted">
        Pin one with a settings: constraint on this workload in the plan file.
      </p>
    </div>
  );
}

export function Score() {
  const [data, setData] = useState<ScoreEnvelope | null>(null);
  // error carries the HTTP status alongside the message, where the plain
  // string this screen used to hold did not: NewRun.tsx's existing 409
  // handling (the device-claimed refusal) never needed to tell one error
  // apart from another, since every refusal there renders identically
  // through ErrorState. This screen's 409 does not - it is the one refusal
  // whose body is a population LIST, not a sentence, and losing the status
  // in state would leave render-time with no way to tell "show the list"
  // from "show the sentence" apart from re-parsing every message and hoping
  // an ordinary 400 never happens to look like one.
  const [error, setError] = useState<{ message: string; status?: number } | null>(null);
  const [q, setQ] = useState({ device: '', platform: '', baseline: '', baseline_platform: '' });

  const load = () => {
    setError(null);
    const params = new URLSearchParams(q);
    apiGet(`/api/score?${params}`, ScoreEnvelope).then(setData).catch((e) => {
      setError({ message: e.message, status: e instanceof ApiFailure ? e.status : undefined });
    });
  };

  // The two workload sets are DIFFERENT sets and were being conflated. The
  // envelope's `workloads` is what the plan file asked for; `profile.aggregates`
  // is what the run index could actually answer with (profile.Build only
  // creates an aggregate `if len(rows) > 0`). Printing the requested list under
  // the label "workloads scored" meant a rig index derived from one workload
  // could truthfully-looking claim five - the inverse of this project's "one
  // pass is not three" rule, printed right beside the headline number. They are
  // now shown separately, and a requested workload that produced nothing is
  // named as such rather than being silently absorbed into a list.
  //
  // Membership is tested with hasOwnProperty rather than `in`: `aggregates` is
  // keyed by workload id from the server, and `in` walks the prototype chain,
  // so a workload literally named "constructor" or "toString" would be
  // reported as scored when it produced no aggregate at all.
  const aggregates = data?.profile.aggregates ?? {};
  const scored = Object.keys(aggregates).sort();
  const unscored = (data?.workloads ?? []).filter(
    (w) => !Object.prototype.hasOwnProperty.call(aggregates, w));
  const unevidenced = unevidencedWorkloads(aggregates);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {(['device', 'platform', 'baseline', 'baseline_platform'] as const).map((k) => (
          <input key={k} placeholder={k} value={q[k]} aria-label={k}
            onChange={(e) => setQ({ ...q, [k]: e.target.value })}
            className="rounded border border-line bg-surface px-2 py-1 text-sm" />
        ))}
        <button onClick={load} className="rounded-md bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink hover:brightness-110">Score</button>
      </div>

      {error && (
        error.status === 409
          ? <AmbiguousPopulationState message={error.message} />
          : <ErrorState message={error.message} />
      )}
      {!data && !error && <EmptyState message="Name a device and a baseline, then Score." />}

      {data && unevidenced.length > 0 && (
        <ErrorState message={
          `refusing to show this score: ${unevidenced.join(', ')} reports valid: true with no bundle hashes, ` +
          'so the rig index folded from it cannot be traced to sealed evidence. Re-run `rigbench score` ' +
          'against this device and check the run index.'} />
      )}

      {data && unevidenced.length === 0 && (
        <div className="space-y-3">
          <div className="text-3xl">{data.profile.rig_index.toFixed(1)}</div>
          {/* Scores from different model versions are NEVER comparable, so the
              model is displayed with the number, not hidden in a tooltip. */}
          <div className="text-xs text-muted">
            model {data.profile.score_model} · baseline {data.profile.baseline_device_id}
          </div>
          <div className="flex gap-6 text-sm">
            <span>raster {data.profile.axes.raster.toFixed(1)}</span>
            <span>pacing {data.profile.axes.pacing.toFixed(1)}</span>
            <span>efficiency {data.profile.axes.efficiency.toFixed(1)}</span>
          </div>

          {/* The evidence panel. The rig index above is a derived number; the
              bundle hashes below are the sealed artifacts it derives from, and
              the project's binding invariant is that the two are never
              separable on screen. A screenshot of this pane must always carry
              both. */}
          <div className="relative overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-sm" data-testid="score-aggregates">
              <caption className="pb-1 text-left text-xs text-muted">
                per-workload aggregates — every pass that produced this index, with its sealed bundle
              </caption>
              <thead className="text-left text-muted">
                <tr><th>Workload</th><th>Passes</th><th>Contribution</th><th>Bundles</th></tr>
              </thead>
              <tbody>
                {scored.map((w) => <AggregateRow key={w} name={w} agg={aggregates[w]} />)}
              </tbody>
            </table>
          </div>

          <div className="text-xs text-muted" data-testid="score-requested">
            workloads requested (from the plan): {data.workloads.join(', ') || 'none'}
          </div>
          {unscored.length > 0 && (
            // Not an error - a plan legitimately names workloads this device
            // has not run yet. But it IS the difference between "scored five
            // workloads" and "scored one", so it is stated, not omitted.
            <div className="text-xs text-caveat" data-testid="score-unscored">
              requested but not scored (no indexed passes for this device+platform, contributed
              nothing to the index above): {unscored.join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
