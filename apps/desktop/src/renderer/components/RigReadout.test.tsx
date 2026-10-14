import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { RigResult, RigResultsResponse } from '@shared/bench-types';
import { RigReadout, settingsSummary, verdictFor } from './RigReadout';

init({ debug: false, visualDebug: false });

const RESULT: RigResult = {
  passes: 3, fpsAvg: 74.2, fps1Low: 58.4, frametimeP50Ms: 13.46, frameCapHz: null,
  settings: { preset: 'High', resolution: '2560x1440', upscaler: 'FSR', upscaler_quality: 'Quality' },
  measuredAt: '2026-09-18T10:10:00Z', runId: 'p3', bundleHash: 'a3f9e1b2c4d5e6f7a8b9c21', rejected: 0,
};

const win = window as unknown as { loadkit?: unknown };

function mockResults(res: RigResultsResponse) {
  const results = vi.fn(async () => res);
  win.loadkit = { benchmark: { results } };
  return results;
}

afterEach(() => { delete win.loadkit; });

describe('verdictFor', () => {
  it('uses the shared bands: 60+ great, 30 to 60 playable, under 30 rough', () => {
    expect(verdictFor(60).label).toBe('Great');
    expect(verdictFor(59.9).label).toBe('Playable');
    expect(verdictFor(30).label).toBe('Playable');
    expect(verdictFor(29.9).label).toBe('Rough');
  });
});

describe('settingsSummary', () => {
  it('reads the keys recipes write and drops "off"', () => {
    expect(settingsSummary(RESULT.settings)).toBe('High · 2560×1440 · FSR Quality');
    expect(settingsSummary({ preset: 'Ultra', upscaler: 'off' })).toBe('Ultra');
    expect(settingsSummary({})).toBe('');
  });
});

describe('RigReadout', () => {
  it('shows the measured medians, the verdict and where they came from', async () => {
    const results = mockResults({ status: 'ok', result: RESULT });
    render(<RigReadout gameSlug="elden-ring" />);
    expect(await screen.findByText('74')).toBeInTheDocument();
    expect(results).toHaveBeenCalledWith('elden-ring');
    expect(screen.getByText('58')).toBeInTheDocument();
    expect(screen.getByText('13.5')).toBeInTheDocument();
    expect(screen.getByTestId('rig-verdict')).toHaveTextContent('Great');
    expect(screen.getByText('High · 2560×1440 · FSR Quality')).toBeInTheDocument();
    expect(screen.getByText(/Sealed rigbench run · /)).toBeInTheDocument();
    // Shortened on screen, full hash in the tooltip.
    expect(screen.getByText('a3f9…c21')).toHaveAttribute('title', RESULT.bundleHash);
    // Three passes is authoritative, so no "not yet verified" caveat.
    expect(screen.queryByText(/before a result counts as verified/)).toBeNull();
  });

  // An aggregate-only capture zero-fills its lows. They are unknown, and a 0 would claim the
  // game dropped to zero fps.
  it('shows n/a, never 0, for lows it does not have', async () => {
    mockResults({ status: 'ok', result: { ...RESULT, fps1Low: null, frametimeP50Ms: null } });
    render(<RigReadout gameSlug="alien-isolation" />);
    expect(await screen.findAllByText('n/a')).toHaveLength(2);
    // The bar's axis has a decorative (aria-hidden) "0" tick; no figure may read 0.
    expect(screen.queryAllByText('0').filter((el) => !el.closest('[aria-hidden]'))).toHaveLength(0);
  });

  it('puts the caveats next to the numbers', async () => {
    mockResults({ status: 'ok', result: { ...RESULT, passes: 1, frameCapHz: 60, fpsAvg: 59.8, rejected: 2 } });
    render(<RigReadout gameSlug="elden-ring" />);
    expect(await screen.findByText(/Capped at 60 Hz/)).toBeInTheDocument();
    expect(screen.getByText(/1 pass\. It takes 3 before a result counts as verified/)).toBeInTheDocument();
    expect(screen.getByText(/2 runs failed an integrity check and were left out/)).toBeInTheDocument();
  });

  it('says so when this machine has no result, and offers a run when one can start', async () => {
    mockResults({ status: 'none', rejected: 0, runnable: true });
    const onRun = vi.fn();
    render(<RigReadout gameSlug="hades-ii" onRunBenchmark={onRun} />);
    expect(await screen.findByText('Not benchmarked on this machine yet.')).toBeInTheDocument();
    expect(screen.getByTestId('rig-verdict')).toHaveTextContent('Untested');
    expect(screen.getByText('Benchmark ready.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Benchmark on this rig' }));
    expect(onRun).toHaveBeenCalledOnce();
  });

  it('offers Run again under a measured result when a run can start', async () => {
    mockResults({ status: 'ok', result: RESULT, runnable: true });
    const onRun = vi.fn();
    render(<RigReadout gameSlug="elden-ring" onRunBenchmark={onRun} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run again' }));
    expect(onRun).toHaveBeenCalledOnce();
    // Measured: no "Benchmark ready" badge, that's for a game with no result yet.
    expect(screen.queryByText('Benchmark ready.')).toBeNull();
  });

  // Offline (no live target), or an older main process that doesn't say: no dead button.
  it.each([false, undefined])('offers no Run again when runnable is %s', async (runnable) => {
    mockResults({ status: 'ok', result: RESULT, ...(runnable === undefined ? {} : { runnable }) });
    render(<RigReadout gameSlug="elden-ring" onRunBenchmark={vi.fn()} />);
    await screen.findByText('74');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers no run button when the caller cannot start one', async () => {
    mockResults({ status: 'none', rejected: 0, runnable: true });
    render(<RigReadout gameSlug="hades-ii" />);
    await screen.findByText('Not benchmarked on this machine yet.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  // Offline with a remembered recipe: results can be read, but there's no live target to run,
  // so the Benchmark tab would have nothing to start. A dead button is worse than none.
  it('offers no run button when no live target exists', async () => {
    mockResults({ status: 'none', rejected: 0, runnable: false });
    render(<RigReadout gameSlug="hades-ii" onRunBenchmark={vi.fn()} />);
    await screen.findByText('Not benchmarked on this machine yet.');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Benchmark ready.')).toBeNull();
  });

  // Offline and nothing remembered: it must not claim the game can't be benchmarked, nor that
  // it's untested.
  it('says it could not check, rather than guessing, when results are unavailable', async () => {
    mockResults({ status: 'unavailable' });
    render(<RigReadout gameSlug="elden-ring" onRunBenchmark={vi.fn()} />);
    expect(await screen.findByText('Couldn’t check for benchmark results right now.')).toBeInTheDocument();
    expect(screen.getByTestId('rig-verdict')).toHaveTextContent('Unknown');
    expect(screen.queryByText(/can.t benchmark/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('never shows the previous game’s numbers while the next game’s answer loads', async () => {
    let resolveSecond: (r: RigResultsResponse) => void = () => {};
    const results = vi.fn()
      .mockResolvedValueOnce({ status: 'ok', result: RESULT })
      .mockImplementationOnce(() => new Promise<RigResultsResponse>((r) => { resolveSecond = r; }));
    win.loadkit = { benchmark: { results } };
    const { rerender } = render(<RigReadout gameSlug="elden-ring" />);
    expect(await screen.findByText('74')).toBeInTheDocument();
    rerender(<RigReadout gameSlug="hades-ii" />);
    expect(screen.queryByText('74')).toBeNull();
    resolveSecond({ status: 'none', rejected: 0, runnable: false });
    expect(await screen.findByText('Not benchmarked on this machine yet.')).toBeInTheDocument();
  });

  it('says Loadkit cannot measure a game with no published benchmark', async () => {
    mockResults({ status: 'no-target' });
    render(<RigReadout gameSlug="balatro" />);
    expect(await screen.findByText(/can.t benchmark this game yet/)).toBeInTheDocument();
  });
});
