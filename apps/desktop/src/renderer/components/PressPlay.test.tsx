import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider, createStore } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { BenchmarkCheckResult, BenchmarkOutcome, BenchmarkReveal, BenchmarkStartResult, RigResult } from '@shared/bench-types';
import { PressPlaySheet } from './PressPlaySheet';
import { PressPlayLayer } from './PressPlayLayer';
import { pressPlayAtom } from '../lib/pressPlay';

init({ debug: false, visualDebug: false });

const win = window as unknown as { loadkit?: unknown };
afterEach(() => { delete win.loadkit; });

const READY: BenchmarkCheckResult = {
  status: 'ready', unverified: false, session: 'game', buildChecked: true,
  limiters: { lift: [{ layer: 'game', label: 'Vertical Sync' }, { layer: 'proton', label: 'Proton vsync override' }], cannot: [] },
};
const RESULT: RigResult = {
  passes: 3, fpsAvg: 74, fps1Low: 58, frametimeP50Ms: 13.5, frameCapHz: null,
  settings: { preset: 'High', resolution: '1280x800' }, measuredAt: '2026-09-22T21:17:00Z',
  runId: 'p3', bundleHash: 'a3f9e1b2c4d5e6f7', rejected: 0,
};

function mockApi(over: Partial<{
  check: () => Promise<BenchmarkCheckResult>;
  start: () => Promise<BenchmarkStartResult>;
  takeReveal: () => Promise<BenchmarkReveal | null>;
}> = {}) {
  const api = {
    check: vi.fn(over.check ?? (async () => READY)),
    start: vi.fn(over.start ?? (() => new Promise<BenchmarkStartResult>(() => {}))),
    takeReveal: vi.fn(over.takeReveal ?? (async () => null)),
    results: vi.fn(async () => ({ status: 'ok' as const, result: RESULT })),
  };
  win.loadkit = { benchmark: api };
  return api;
}

function sheet(props: Partial<Parameters<typeof PressPlaySheet>[0]> = {}) {
  return render(<PressPlaySheet gameSlug="elden-ring" gameName="Elden Ring" onClose={vi.fn()} onRan={vi.fn()} {...props} />);
}

describe('PressPlaySheet', () => {
  it('says what will happen and offers Start only once the checks pass', async () => {
    mockApi();
    sheet();
    expect(screen.getByText('Checking this rig…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /start benchmark/i })).toBeNull();
    expect(await screen.findByRole('button', { name: /start benchmark/i })).toBeInTheDocument();
    expect(screen.getByText(/Loadkit closes its window/)).toBeInTheDocument();
    expect(screen.getByText('Hands off the controller.')).toBeInTheDocument();
    expect(screen.getByText('Game Mode')).toBeInTheDocument();
    expect(screen.getByText('Installed build matches')).toBeInTheDocument();
  });

  it('never claims the runner is ready before it has been checked', async () => {
    mockApi();
    sheet();
    await screen.findByRole('button', { name: /start benchmark/i });
    expect(screen.getByText('Downloaded and checked after you press Start')).toBeInTheDocument();
  });

  it('flags an unconfirmed build as a caveat, not a pass', async () => {
    mockApi({ check: async () => ({ ...READY, unverified: true }) });
    sheet();
    expect(await screen.findByText('Game build not confirmed')).toBeInTheDocument();
    expect(screen.queryByText('Installed build matches')).toBeNull();
  });

  it('shows the frame limits it will lift and says they are put back', async () => {
    mockApi();
    sheet();
    await screen.findByRole('button', { name: /start benchmark/i });
    expect(screen.getByText('Game vsync off for the run')).toBeInTheDocument();
    expect(screen.getByText('Proton vsync override for the run')).toBeInTheDocument();
    expect(screen.getByText('Both are put back when the run ends.')).toBeInTheDocument();
  });

  it('offers Run anyway, with the reason, when a limiter can’t be lifted', async () => {
    mockApi({ check: async () => ({ ...READY, limiters: { lift: [{ layer: 'proton', label: 'Proton vsync override' }], cannot: [{ layer: 'game', reason: 'This benchmark doesn’t say how to turn off the game’s own frame limit.' }] } }) });
    const api = (window as unknown as { loadkit: { benchmark: { start: ReturnType<typeof vi.fn> } } }).loadkit.benchmark;
    sheet();
    const btn = await screen.findByRole('button', { name: /run anyway/i });
    expect(screen.getByText(/Results may cap at your display’s refresh rate/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /start benchmark/i })).toBeNull();
    fireEvent.click(btn);
    expect(api.start).toHaveBeenCalled();
  });

  it('says the one lifted limit is put back, not "both", when only one is lifted', async () => {
    mockApi({ check: async () => ({ ...READY, limiters: { lift: [{ layer: 'proton', label: 'Proton vsync override' }], cannot: [{ layer: 'game', reason: 'This benchmark doesn’t say how to turn off the game’s own frame limit.' }] } }) });
    sheet();
    await screen.findByRole('button', { name: /run anyway/i });
    expect(screen.getByText('It’s put back when the run ends.')).toBeInTheDocument();
    expect(screen.queryByText('Both are put back when the run ends.')).toBeNull();
  });

  // Controller decision: outside SteamOS Game Mode there are two `cannot` entries (game + proton)
  // that share the same reason string. Rendering one <Check> per entry would show the same caveat
  // label twice; exactly one caveat row is correct regardless of how many layers couldn't be lifted.
  it('shows the caveat exactly once even when two layers share the same reason', async () => {
    mockApi({ check: async () => ({ ...READY, limiters: { lift: [], cannot: [
      { layer: 'game', reason: 'This benchmark doesn’t say how to turn off the game’s own frame limit.' },
      { layer: 'proton', reason: 'This benchmark doesn’t say how to turn off the game’s own frame limit.' },
    ] } }) });
    sheet();
    await screen.findByRole('button', { name: /run anyway/i });
    expect(screen.getAllByText(/Results may cap at your display’s refresh rate/).length).toBe(1);
  });

  // Absent until it works: a refused check shows why, with OK, and no Start at all.
  it('shows the failed check and only OK when a check refuses', async () => {
    mockApi({ check: async () => ({ status: 'refused', reason: 'session-mode', detail: 'switch to Game Mode to run this benchmark' }) });
    const onClose = vi.fn();
    sheet({ onClose });
    expect(await screen.findByText('Can’t start yet')).toBeInTheDocument();
    expect(screen.getByText('Session')).toBeInTheDocument();
    expect(screen.getByText('Switch to Game Mode to run this benchmark.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /start benchmark/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('says a run is already going rather than offering a second one', async () => {
    mockApi({ check: async () => ({ status: 'in-progress' }) });
    sheet();
    expect(await screen.findByText(/already running/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /start benchmark/i })).toBeNull();
  });

  it('starts the run with the game’s name, and hands over', async () => {
    const api = mockApi();
    sheet();
    fireEvent.click(await screen.findByRole('button', { name: /start benchmark/i }));
    expect(api.start).toHaveBeenCalledWith('elden-ring', 'Elden Ring');
    expect(screen.getByText('Your screen will go dark in a moment.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a late refusal from start() the same way as one from the check', async () => {
    mockApi({ start: async () => ({ status: 'refused', reason: 'runner-unavailable', detail: 'the rigbench runner could not be downloaded or verified' }) });
    sheet();
    fireEvent.click(await screen.findByRole('button', { name: /start benchmark/i }));
    expect(await screen.findByText('Benchmark runner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'OK' })).toBeInTheDocument();
  });

  it('hands a run that ended in this window to the reveal, and clears the pending reveal', async () => {
    const outcome: BenchmarkOutcome = { kind: 'failed', error: 'could not prepare the recipe', events: [] };
    const api = mockApi({ start: async () => ({ status: 'ran', unverified: false, outcome }) });
    const onRan = vi.fn();
    sheet({ onRan });
    fireEvent.click(await screen.findByRole('button', { name: /start benchmark/i }));
    await waitFor(() => expect(onRan).toHaveBeenCalledWith({ gameSlug: 'elden-ring', gameName: 'Elden Ring', outcome, unverified: false }));
    expect(api.takeReveal).toHaveBeenCalled();
  });

  it('closes on B / Escape without letting it reach the page underneath', async () => {
    mockApi();
    const onClose = vi.fn();
    const underneath = vi.fn();
    window.addEventListener('keydown', underneath);
    sheet({ onClose });
    await screen.findByRole('button', { name: /start benchmark/i });
    fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', underneath);
    expect(onClose).toHaveBeenCalledOnce();
    expect(underneath).not.toHaveBeenCalled();
  });

  it('starts once, however many times Start is pressed', async () => {
    const api = mockApi();
    sheet();
    const btn = await screen.findByRole('button', { name: /start benchmark/i });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(api.start).toHaveBeenCalledOnce();
  });

  it('ignores B / Escape while handing over', async () => {
    mockApi();
    const onClose = vi.fn();
    sheet({ onClose });
    fireEvent.click(await screen.findByRole('button', { name: /start benchmark/i }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('PressPlayLayer', () => {
  const success: BenchmarkOutcome = {
    kind: 'success', runId: 'r1',
    bundles: [{ runId: 'p1', bundleHash: 'h1' }, { runId: 'p2', bundleHash: 'h2' }, { runId: 'p3', bundleHash: 'a3f9e1b2c4d5e6f7' }],
    events: [
      { at: '2026-09-22T21:09:00Z', kind: 'pass_started', detail: 'pass 1' },
      { at: '2026-09-22T21:10:00Z', kind: 'pass_imported', detail: 'p1' },
      { at: '2026-09-22T21:10:01Z', kind: 'bundle_sealed', detail: 'h1' },
    ],
  };

  it('shows the reveal when this window came back from a run', async () => {
    mockApi({ takeReveal: async () => ({ gameSlug: 'elden-ring', gameName: 'Elden Ring', outcome: success, unverified: false }) });
    const store = createStore();
    render(<Provider store={store}><PressPlayLayer /></Provider>);
    expect(await screen.findByText(/Benchmark complete · just now/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Elden Ring' })).toBeInTheDocument();
    // The numbers come from the sealed bundles, through the same readout the game page shows.
    expect(await screen.findByText('74')).toBeInTheDocument();
    expect(screen.getByText('Pass 1 measured')).toBeInTheDocument();
    expect(screen.queryByText(/publish/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(store.get(pressPlayAtom)).toBeNull();
    expect(screen.queryByTestId('benchmark-reveal')).toBeNull();
  });

  it('shows no number for a run that did not finish, and offers to try again', async () => {
    const failed: BenchmarkOutcome = { kind: 'failed', error: 'route checkpoint not reached', events: [] };
    mockApi({ takeReveal: async () => ({ gameSlug: 'elden-ring', gameName: 'Elden Ring', outcome: failed, unverified: false }) });
    const store = createStore();
    render(<Provider store={store}><PressPlayLayer /></Provider>);
    expect(await screen.findByText('Benchmark didn’t finish · just now')).toBeInTheDocument();
    expect(screen.getByText('Route checkpoint not reached.')).toBeInTheDocument();
    expect(screen.queryByText('74')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(store.get(pressPlayAtom)).toEqual({ kind: 'sheet', gameSlug: 'elden-ring', gameName: 'Elden Ring' });
    expect(await screen.findByRole('button', { name: /start benchmark/i })).toBeInTheDocument();
  });

  // The pass-count caveat is the readout card's own, from the same bundles the numbers come
  // from; the reveal adds only what the card can't know.
  it('says when the build was not confirmed, and leaves pass counts to the readout', async () => {
    mockApi({ takeReveal: async () => ({ gameSlug: 'elden-ring', gameName: 'Elden Ring', outcome: { ...success, bundles: [success.bundles[0]] }, unverified: true }) });
    render(<Provider store={createStore()}><PressPlayLayer /></Provider>);
    expect(await screen.findByText(/couldn’t confirm against the verified one/)).toBeInTheDocument();
    expect(screen.queryByText(/fewer than 3/)).toBeNull();
  });

  // A cold measured run under-reports: the caveat sits next to the number it qualifies.
  it('caveats a result measured without a completed warm-up', async () => {
    mockApi({ takeReveal: async () => ({ gameSlug: 'elden-ring', gameName: 'Elden Ring', outcome: { ...success, warmup: 'cold' }, unverified: false }) });
    render(<Provider store={createStore()}><PressPlayLayer /></Provider>);
    expect(await screen.findByText(/treats them as a cold-cache run/)).toBeInTheDocument();
    expect(screen.getByText('Warm-up not counted')).toBeInTheDocument();
  });

  it('renders nothing when there is nothing to reveal or confirm', async () => {
    const api = mockApi();
    const { container } = render(<Provider store={createStore()}><PressPlayLayer /></Provider>);
    await waitFor(() => expect(api.takeReveal).toHaveBeenCalledOnce());
    expect(container).toBeEmptyDOMElement();
  });

  it('opens the confirm sheet when a page asks for it', async () => {
    mockApi();
    const store = createStore();
    render(<Provider store={store}><PressPlayLayer /></Provider>);
    act(() => store.set(pressPlayAtom, { kind: 'sheet', gameSlug: 'elden-ring', gameName: 'Elden Ring' }));
    expect(await screen.findByRole('dialog', { name: 'Elden Ring' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(store.get(pressPlayAtom)).toBeNull();
  });
});
