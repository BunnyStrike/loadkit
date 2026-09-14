import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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

  it('surfaces an API refusal verbatim rather than a blank table', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ error: 'opening the run index failed' }), { status: 500 })));
    render(<Results />);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('opening the run index failed'));
  });
});
