import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { Results } from './Results';
import runs from '../api/fixtures/runs.json';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(JSON.stringify(runs), { status: 200 })));
});

describe('Results', () => {
  it('shows every run with its evidence beside the number', async () => {
    render(<Results />);
    const row = await screen.findByTestId(`run-${(runs as any[])[0].run_id}`);
    // The core rule, asserted in the UI: a figure and its provenance are
    // rendered together, so a screenshot of this screen can never show an
    // unevidenced number.
    expect(row).toHaveTextContent((runs as any[])[0].capture_source);
    expect(row.textContent).toMatch(/[0-9a-f]{12}/); // short bundle hash
  });

  it('renders the frame-cap badge on a capped run, beside the number it disqualifies', async () => {
    // "Frame-cap prominent, not buried" is a named honesty rule, and until
    // this test existed it had no gate: the golden fixture recorded only
    // uncapped runs, `omitempty` dropped frame_cap_hz from every row, and
    // deleting the badge's JSX outright left the whole suite green. The
    // fixture now carries a genuinely capped run (see seedStore in
    // internal/uiserver/runs_test.go, on a device that no scored profile
    // reads) so this asserts against real handler output rather than a
    // hand-built stub.
    const capped = (runs as any[]).find((r) => r.frame_cap_hz != null);
    expect(capped, 'the golden fixture must contain a frame-capped run or this rule has no gate')
      .toBeDefined();
    render(<Results />);
    const row = await screen.findByTestId(`run-${capped.run_id}`);
    expect(row).toHaveTextContent(`capped ${capped.frame_cap_hz}Hz`);

    // ...and an UNcapped run must not grow the badge, so the assertion above
    // is testing the flag rather than something that always renders.
    const clean = (runs as any[]).find((r) => r.frame_cap_hz == null);
    expect(screen.getByTestId(`run-${clean.run_id}`)).not.toHaveTextContent(/capped/);
  });

  it('renders n/a, not 0.00, for the 1% low of an aggregate-only run', async () => {
    // An aggregate capture's fps_1pct_low is zero-filled, not measured.
    // "0.00" there reads as "the game dropped to zero fps"; the rule across
    // the Rig apps is that a figure the source doesn't have reads "n/a".
    const agg = (runs as any[]).find((r) => r.aggregate === true);
    expect(agg, 'the golden fixture must contain an aggregate-only run or this rule has no gate')
      .toBeDefined();
    render(<Results />);
    const row = await screen.findByTestId(`run-${agg.run_id}`);
    expect(row).not.toHaveTextContent('0.00');
    const na = within(row).getByText('n/a');
    expect(na).toHaveAttribute('title', expect.stringMatching(/aggregate/i));
    // fps_avg IS real on an aggregate run and must still print.
    expect(row).toHaveTextContent(agg.fps_avg.toFixed(2));

    // A measured run keeps its number, so the n/a above is the flag's doing.
    const measured = (runs as any[]).find((r) => r.aggregate === false);
    const mrow = screen.getByTestId(`run-${measured.run_id}`);
    expect(mrow).toHaveTextContent(measured.fps_1pct_low.toFixed(2));
    expect(mrow).not.toHaveTextContent('n/a');
  });

  it('renders n/a for a zero 1% low from a server that does not send the aggregate flag', async () => {
    const legacy = (runs as any[]).map(({ aggregate, ...rest }) => rest);
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify(legacy), { status: 200 })));
    const zero = legacy.find((r) => r.fps_1pct_low === 0);
    render(<Results />);
    const row = await screen.findByTestId(`run-${zero.run_id}`);
    expect(row).not.toHaveTextContent('0.00');
    expect(within(row).getByText('n/a')).toHaveAttribute('title', expect.stringMatching(/not measured/i));
  });

  it('surfaces an API refusal verbatim rather than a blank table', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: 'opening the run index failed' }), { status: 500 })));
    render(<Results />);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('opening the run index failed'));
  });
});
