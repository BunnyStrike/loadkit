import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Score } from './Score';
import score from '../api/fixtures/score.json';

// score.json is emitted by internal/uiserver/parity_test.go from the REAL
// handler, so these assertions run against the shape the server actually
// serves - not a hand-written stand-in that could drift from it.
function stubScore(body: unknown = score) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
}

async function loadScore() {
  render(<Score />);
  await userEvent.type(screen.getByLabelText('device'), 'devA');
  await userEvent.type(screen.getByLabelText('platform'), 'platA');
  await userEvent.type(screen.getByLabelText('baseline'), 'devA');
  await userEvent.type(screen.getByLabelText('baseline_platform'), 'platA');
  await userEvent.click(screen.getByRole('button', { name: 'Score' }));
}

describe('Score', () => {
  beforeEach(() => stubScore());

  it('never shows a rig index without the bundle hashes it came from', async () => {
    await loadScore();
    // The headline number.
    await screen.findByText('100.0');
    // ...and, on the same screen, the sealed evidence behind it. This is the
    // project's binding invariant asserted in the UI: a screenshot of this
    // pane cannot show a rig index with nothing tying it to a bundle.
    const row = await screen.findByTestId('aggregate-alien-isolation');
    expect(row.textContent).toMatch(/[0-9a-f]{12}/);
    expect(row).toHaveTextContent('abc123def456'.slice(0, 12));
    // n_passes beside it: "one pass is not three", so how many passes fed the
    // aggregate has to be visible, not inferred. The fixture's workload is
    // scored from three passes (see seedStore in internal/uiserver/runs_test.go,
    // which seeds enough passes to clear the plan's floor).
    expect(within(row).getByText('3')).toBeInTheDocument();
  });

  it('separates the requested workload list from the ones that actually scored', async () => {
    await loadScore();
    // The fixture's plan requests two workloads; only one has indexed passes.
    // Labelling the requested list "workloads scored" - which this screen used
    // to do - is a false claim printed beside a number.
    const requested = await screen.findByTestId('score-requested');
    expect(requested).toHaveTextContent('requested');
    expect(requested).toHaveTextContent('alien-isolation, cyberpunk2077');

    const unscored = screen.getByTestId('score-unscored');
    expect(unscored).toHaveTextContent('cyberpunk2077');
    expect(unscored).toHaveTextContent(/contributed\s+nothing/);

    // ...and the workload that DID produce an aggregate is the only row in
    // the evidence table.
    const table = screen.getByTestId('score-aggregates');
    expect(within(table).getAllByTestId(/^aggregate-/)).toHaveLength(1);
    expect(screen.queryByTestId('aggregate-cyberpunk2077')).toBeNull();
  });

  it('labels a valid device-side aggregate "eligible", never "contributed"', async () => {
    // The response only carries the DEVICE's aggregate (profile.Profile.Aggregates);
    // score.ComputeAxes also requires the BASELINE's aggregate for this workload to
    // exist and be valid, and this response says nothing about that side at all - the
    // committed fixture scores a device against itself, so it can't surface the gap.
    // "contributed" would claim a fact half of which lives in data never sent here;
    // "eligible" is what a valid device-side aggregate alone actually proves. This
    // test exists so reverting to the stronger word fails loudly.
    await loadScore();
    const row = await screen.findByTestId('aggregate-alien-isolation');
    expect(row).toHaveTextContent('eligible');
    expect(row).not.toHaveTextContent('contributed');
  });

  it('says why an invalid aggregate contributed nothing, rather than listing it as scored', async () => {
    // score.ComputeAxes silently skips an aggregate that is invalid on either
    // side, so an invalid workload can sit in `aggregates` having contributed
    // nothing at all. The reason is the actionable part and must be rendered.
    stubScore({
      ...score,
      profile: {
        ...score.profile,
        aggregates: {
          'alien-isolation': {
            ...score.profile.aggregates['alien-isolation'],
            valid: false,
            invalid_reason: 'spread 12.4% exceeds 5.0% band',
            raster_unusable: true,
            frame_cap_hz: 60,
          },
        },
      },
    });
    await loadScore();
    const row = await screen.findByTestId('aggregate-alien-isolation');
    expect(row).toHaveTextContent('excluded');
    expect(row).toHaveTextContent('spread 12.4% exceeds 5.0% band');
    // Frame-cap prominent, not buried - beside the row whose throughput it
    // disqualifies.
    expect(row).toHaveTextContent('raster unusable');
    expect(row).toHaveTextContent('60Hz');
  });

  it('refuses to render anything when the response lost its bundle hashes', async () => {
    // The zod schema requires the bundle_hashes FIELD on every aggregate, so
    // an evidence-stripped response must fail to parse and surface as an error
    // state. Failing toward "no number" is the rule; a rig index rendered from
    // a body with no hashes would be failing toward "a number".
    const stripped = JSON.parse(JSON.stringify(score));
    delete stripped.profile.aggregates['alien-isolation'].bundle_hashes;
    stubScore(stripped);
    await loadScore();
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByText('100.0')).toBeNull();
  });

  it('names every pass quarantine excluded, and why', async () => {
    // The spec's rule is that an exclusion is never silent. n_passes and
    // bundle_hashes describe only what CONTRIBUTED, so without this an
    // operator cannot tell "I captured two passes" from "I captured three and
    // one was quarantined" - two different situations calling for two
    // different actions. score's JSON has always carried `excluded`; the
    // console dropped it, because the zod object did not declare it.
    const body = JSON.parse(JSON.stringify(score));
    body.profile.aggregates['alien-isolation'].excluded = [
      { bundle_hash: 'deadbeefcafe0123', reason: 'box collision 2026-08-05', source: 'local' },
    ];
    stubScore(body);
    await loadScore();
    const excluded = await screen.findByTestId('excluded-alien-isolation');
    expect(excluded).toHaveTextContent('deadbeefcafe');
    expect(excluded).toHaveTextContent('box collision 2026-08-05');
    expect(excluded).toHaveTextContent('local');
  });

  it('renders an exclusion whose reason or source is empty without dropping it', async () => {
    // The wire contract puts no minimum length on either field, so a blank one
    // must still print as an exclusion with a named gap. Rendering nothing, or
    // a dangling separator, would put an unexplained hole back in the pass
    // count - the exact thing `excluded` exists to prevent.
    const body = JSON.parse(JSON.stringify(score));
    body.profile.aggregates['alien-isolation'].excluded = [
      { bundle_hash: 'deadbeefcafe0123', reason: '', source: '' },
    ];
    stubScore(body);
    await loadScore();
    const excluded = await screen.findByTestId('excluded-alien-isolation');
    expect(excluded).toHaveTextContent('deadbeefcafe');
    expect(excluded).toHaveTextContent('no reason reported');
  });

  it('shows no exclusion list when nothing was excluded', async () => {
    // `excluded` is omitempty on the Go side, so a clean aggregate omits the
    // key. An empty list rendered anyway would imply an exclusion happened.
    await loadScore();
    await screen.findByTestId('aggregate-alien-isolation');
    expect(screen.queryByTestId('excluded-alien-isolation')).toBeNull();
  });

  it('badges a multi-regime capture, which is counted rather than excluded', async () => {
    // /api/score serves multi_regime (profile.schema.json lists it, so
    // handleScore's validate-before-serve step passes it through), and unlike
    // raster_unusable it gates nothing: ComputeAxes never reads it, so this
    // workload's FPS still feeds the Raster axis and the rig index. The zod
    // object is non-strict, so leaving the field undeclared dropped it
    // silently and a multi-regime capture rendered as an ordinary one.
    const body = JSON.parse(JSON.stringify(score));
    body.profile.aggregates['alien-isolation'].multi_regime = true;
    stubScore(body);
    await loadScore();
    const row = await screen.findByTestId('aggregate-alien-isolation');
    expect(row).toHaveTextContent('multi-regime');
    // Still eligible: the badge is a disclosure, not an exclusion, and saying
    // otherwise would claim more than the response does.
    expect(row).toHaveTextContent('eligible');
    expect(row).toHaveTextContent('still counted');
  });

  it('does not claim a multi-regime capture was counted when the aggregate is invalid', async () => {
    // ComputeAxes skips an invalid aggregate outright, so "still counted"
    // would assert a contribution that never happened - the badge must not
    // claim more than the row beside it does.
    const body = JSON.parse(JSON.stringify(score));
    body.profile.aggregates['alien-isolation'].multi_regime = true;
    body.profile.aggregates['alien-isolation'].valid = false;
    body.profile.aggregates['alien-isolation'].invalid_reason = 'spread 12.4% exceeds 5.0% band';
    stubScore(body);
    await loadScore();
    const row = await screen.findByTestId('aggregate-alien-isolation');
    expect(row).toHaveTextContent('multi-regime');
    expect(row).not.toHaveTextContent('still counted');
  });

  it('says nothing about regimes when the response does not report one', async () => {
    // omitempty means an ordinary capture arrives with the field ABSENT.
    // A badge that showed up unconditionally would label every workload.
    await loadScore();
    const row = await screen.findByTestId('aggregate-alien-isolation');
    expect(row).not.toHaveTextContent('multi-regime');
  });

  it('still shows the clean workloads when another workload is fully quarantined', async () => {
    // score.Aggregate_ emits n_passes: 0 and bundle_hashes: [] for a workload
    // whose every pass was quarantined, and profile.schema.json permits it -
    // so /api/score answers 200 with a schema-valid document. The console's
    // zod schema used to require a NON-EMPTY hash list, and because the whole
    // envelope is parsed as one unit, that rejection blanked the entire Score
    // screen: quarantining one workload hid the two clean workloads' numbers
    // and the rig index with it. Failing toward "no screen at all" is not
    // failing toward "no number".
    const body = JSON.parse(JSON.stringify(score));
    body.profile.aggregates['cyberpunk2077'] = {
      workload: 'cyberpunk2077', n_passes: 0, fps_avg: 0, fps_1pct_low: 0, pacing_ms: 0,
      spread_pct: 0, bundle_hashes: [], valid: false,
      invalid_reason: 'no passes (all 3 excluded by quarantine)',
    };
    stubScore(body);
    await loadScore();
    // The clean workload's number and evidence are still on screen...
    await screen.findByText('100.0');
    const clean = await screen.findByTestId('aggregate-alien-isolation');
    expect(clean).toHaveTextContent('abc123def456');
    // ...and the fully-quarantined one is present and says why, rather than
    // being the reason nothing rendered.
    const gone = screen.getByTestId('aggregate-cyberpunk2077');
    expect(gone).toHaveTextContent('all 3 excluded by quarantine');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses the whole score when an aggregate claims valid with no bundle hashes', async () => {
    // The one hash-list state score.Aggregate_ can never produce: it sets an
    // InvalidReason before an empty hash list can be reported valid. Arriving
    // anyway means the number and its evidence came apart upstream, and the
    // rig index is folded from these same aggregates - so the response is
    // refused entirely rather than rendered with one row quietly dropped.
    const body = JSON.parse(JSON.stringify(score));
    body.profile.aggregates['alien-isolation'].bundle_hashes = [];
    body.profile.aggregates['alien-isolation'].valid = true;
    stubScore(body);
    await loadScore();
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('alien-isolation');
    expect(screen.queryByText('100.0')).toBeNull();
    expect(screen.queryByTestId('score-aggregates')).toBeNull();
  });

  it('shows every candidate population as its own list item on a 409, not one collapsed sentence', async () => {
    // The exact shape store.AmbiguousPopulationError.Error() produces
    // (internal/store/store.go): one intro line, then "\n  " + one line per
    // population from describePopulation - settings sorted, then
    // cache_warmed, primed, pass count, each joined by two spaces.
    const message =
      'workload alien-isolation has 2 comparable populations; name one in the plan:\n' +
      '  resolution=3840x2160  cache_warmed=true  primed=true  3 passes\n' +
      '  resolution=2560x1440  cache_warmed=true  primed=true  3 passes';
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: message }), { status: 409 })));

    await loadScore();

    const alert = await screen.findByTestId('score-ambiguous');
    expect(alert).toHaveTextContent('alien-isolation');
    // Each candidate renders as its own <li>, not merged into the intro's
    // sentence - this is the point of the 409: the operator has to see WHAT
    // differs (the resolution) to know which settings: constraint pins it.
    const items = within(alert).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('3840x2160');
    expect(items[1]).toHaveTextContent('2560x1440');
    // The generic ErrorState path must not ALSO render for this refusal.
    expect(screen.queryByText('100.0')).toBeNull();
  });

  it('falls back to the plain error state for a 409 whose body does not parse as a population list', async () => {
    // Defensive path: any other 409-shaped message (or a future refusal that
    // reuses the status code for something else) must still render, just
    // without the list structure that only makes sense for this one shape.
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: 'some other conflict' }), { status: 409 })));

    await loadScore();

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('some other conflict');
    expect(screen.queryByTestId('score-ambiguous')).toBeNull();
  });
});
