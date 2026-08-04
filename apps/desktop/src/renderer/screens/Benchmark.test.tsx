import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { BenchmarkOutcome, BenchmarkTarget } from '@shared/bench-types';
import { BenchmarkAffordance, Benchmark } from './Benchmark';

init({ debug: false, visualDebug: false });

const TARGET: BenchmarkTarget = {
  id: 't1',
  gameSlug: 'alien-isolation',
  steamAppId: '214490',
  rigbenchRecipeId: 'alien-isolation',
  recipeBody: 'recipe body',
  appliesTo: ['steam-machine'],
  requiresSession: 'any',
  buildMismatchPolicy: 'warn',
};

function mockLoadkitBenchmark(overrides: Partial<{
  getTarget: (slug: string) => Promise<BenchmarkTarget | null>;
  start: (slug: string) => Promise<unknown>;
  reattach: (slug: string) => Promise<unknown>;
  dismissResult: (slug: string) => Promise<void>;
}> = {}) {
  (window as any).loadkit = {
    benchmark: {
      getTarget: overrides.getTarget ?? vi.fn(async () => null),
      start: overrides.start ?? vi.fn(async () => ({ status: 'ran', unverified: false, outcome: { kind: 'unknown' } })),
      reattach: overrides.reattach ?? vi.fn(async () => ({ status: 'none' })),
      dismissResult: overrides.dismissResult ?? vi.fn(async () => undefined),
    },
  };
}

beforeEach(() => {
  delete (window as any).loadkit;
});

describe('BenchmarkAffordance', () => {
  it('renders no Benchmark affordance when no target exists', async () => {
    mockLoadkitBenchmark({ getTarget: vi.fn(async () => null) });
    render(<BenchmarkAffordance gameSlug="no-such-game" os="linux" onStart={vi.fn()} />);
    await waitFor(() => expect((window as any).loadkit.benchmark.getTarget).toHaveBeenCalledWith('no-such-game'));
    expect(screen.queryByRole('button', { name: /benchmark/i })).toBeNull();
  });

  it('renders no Benchmark affordance on macOS', async () => {
    const getTarget = vi.fn(async () => TARGET);
    mockLoadkitBenchmark({ getTarget });
    render(<BenchmarkAffordance gameSlug="alien-isolation" os="macos" onStart={vi.fn()} />);
    // Never even asks for a target — there is no rigbench darwin build to run one against.
    await new Promise((r) => setTimeout(r, 0));
    expect(getTarget).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /benchmark/i })).toBeNull();
  });

  it('renders the affordance and calls onStart with the resolved target when one exists', async () => {
    mockLoadkitBenchmark({ getTarget: vi.fn(async () => TARGET) });
    const onStart = vi.fn();
    render(<BenchmarkAffordance gameSlug="alien-isolation" os="linux" onStart={onStart} />);
    const btn = await screen.findByRole('button', { name: /benchmark/i });
    fireEvent.click(btn);
    expect(onStart).toHaveBeenCalledWith(TARGET);
  });
});

describe('Benchmark', () => {
  it('shows the bundle hash with a successful result', async () => {
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r1',
      bundles: [{ runId: 'p1', bundleHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, { runId: 'p2', bundleHash: 'bbbb' }, { runId: 'p3', bundleHash: 'cccc' }],
      events: [],
    };
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'resolved', outcome })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    expect(await screen.findByText(/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/)).toBeTruthy();
    expect(screen.getByText('bbbb')).toBeTruthy();
    expect(screen.getByText('cccc')).toBeTruthy();
    // Three passes clears couchrig's authoritative bar — no "not yet authoritative" label.
    expect(screen.queryByText(/not yet authoritative/i)).toBeNull();
  });

  it('shows a prominent frame-cap notice when the run was capped', async () => {
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r1',
      bundles: [{ runId: 'p1', bundleHash: 'hash1' }, { runId: 'p2', bundleHash: 'hash2' }, { runId: 'p3', bundleHash: 'hash3' }],
      events: [{ at: '2026-08-03T00:00:00Z', kind: 'frame_cap_detected', detail: '60' }],
    };
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'resolved', outcome })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toMatch(/frame-capped/i);
    expect(notice.textContent).toMatch(/60/);
  });

  it('honestly says it cannot tell whether an uncapped-looking result was actually capped (fix round 1, Important 1)', async () => {
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r1',
      bundles: [{ runId: 'p1', bundleHash: 'hash1' }, { runId: 'p2', bundleHash: 'hash2' }, { runId: 'p3', bundleHash: 'hash3' }],
      events: [], // no frame_cap_detected event — must NOT be read as "confirmed not capped"
    };
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'resolved', outcome })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    expect(await screen.findByText(/cannot determine whether this run was frame-capped/i)).toBeTruthy();
    // Silence would read as "not capped" — the fix is that this line is never absent on success.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('labels a single-pass result as not yet authoritative', async () => {
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r1',
      bundles: [{ runId: 'p1', bundleHash: 'onlyhash' }],
      events: [],
    };
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'resolved', outcome })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    expect(await screen.findByText(/not yet authoritative/i)).toBeTruthy();
    expect(screen.getByText('onlyhash')).toBeTruthy();
  });

  it('renders an actionable message for a session-mode refusal, never a stack trace', async () => {
    mockLoadkitBenchmark({
      reattach: vi.fn(async () => ({ status: 'none' })),
      start: vi.fn(async () => ({ status: 'refused', reason: 'session-mode', detail: 'switch to Desktop Mode to run this benchmark' })),
    });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    const startBtn = await screen.findByRole('button', { name: /start benchmark/i });
    fireEvent.click(startBtn);
    expect(await screen.findByText(/Desktop Mode/i)).toBeTruthy();
    expect(screen.queryByText(/at Object|at Module|\.tsx:\d+/)).toBeNull();
  });

  it('shows no number for an unknown outcome', async () => {
    const outcome: BenchmarkOutcome = { kind: 'unknown' };
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'resolved', outcome })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    await screen.findByText(/no result could be determined/i);
    expect(screen.queryByText(/bundle hash/i)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows no number for an abandoned outcome', async () => {
    const outcome: BenchmarkOutcome = { kind: 'abandoned' };
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'resolved', outcome })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    await screen.findByText(/did not finish/i);
    expect(screen.queryByText(/bundle hash/i)).toBeNull();
  });

  it('does not offer to start a new benchmark when one is already in progress', async () => {
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'in-progress' })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    await screen.findByText(/already running/i);
    expect(screen.queryByRole('button', { name: /start benchmark/i })).toBeNull();
  });

  it('surfaces windowRestoreFailed instead of swallowing it', async () => {
    const outcome: BenchmarkOutcome = { kind: 'unknown', windowRestoreFailed: true };
    mockLoadkitBenchmark({ reattach: vi.fn(async () => ({ status: 'resolved', outcome })) });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    expect(await screen.findByText(/could not recreate its window/i)).toBeTruthy();
  });

  it('labels an unverified successful result rather than presenting it as confirmed', async () => {
    mockLoadkitBenchmark({
      reattach: vi.fn(async () => ({ status: 'none' })),
      start: vi.fn(async () => ({
        status: 'ran', unverified: true,
        outcome: { kind: 'success', runId: 'r1', bundles: [{ runId: 'p1', bundleHash: 'h1' }], events: [] },
      })),
    });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /start benchmark/i }));
    expect(await screen.findByText(/unverified \(or unconfirmable\) installed build/i)).toBeTruthy();
  });

  it('labels an unverified result recovered via reattach() too — the path that actually fires for a real, successful run (fix round 1, Important 2)', async () => {
    // This is the scenario the fix round exists for: a REAL run destroys the renderer that
    // called start(), so a real result only ever reaches the UI through reattach() on the NEXT
    // mount — never through start()'s own return value. unverified must survive that path.
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r1', bundles: [{ runId: 'p1', bundleHash: 'h1' }], events: [],
    };
    mockLoadkitBenchmark({
      reattach: vi.fn(async () => ({ status: 'resolved', outcome, unverified: true })),
    });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    expect(await screen.findByText(/unverified \(or unconfirmable\) installed build/i)).toBeTruthy();
  });

  it('THE CRITICAL PROOF: a result delivered only via reattach() (start()\'s own IPC response never arriving, exactly as happens after a real destroy/recreate cycle) still shows the bundle hash', async () => {
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'alien-isolation-1000',
      bundles: [{ runId: 'alien-isolation-1000-p1', bundleHash: 'f'.repeat(64) }],
      events: [],
    };
    // start() is deliberately given a promise that NEVER settles — modeling the real production
    // behavior exactly: destroyWindow() tears down the calling renderer, so its own
    // ipcRenderer.invoke('loadkit:benchmark:start', ...) promise never resolves either. The ONLY
    // way this outcome can ever reach a screen is through a later mount's reattach() call.
    mockLoadkitBenchmark({
      reattach: vi.fn(async () => ({ status: 'resolved', outcome, unverified: false })),
      start: vi.fn(() => new Promise(() => {})),
    });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    expect(await screen.findByText('f'.repeat(64))).toBeTruthy();
  });

  it('calls reattach() scoped to THIS game\'s slug, not unscoped (fix round 2, Critical)', async () => {
    const reattach = vi.fn(async () => ({ status: 'none' }));
    mockLoadkitBenchmark({ reattach });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    await waitFor(() => expect(reattach).toHaveBeenCalledWith('alien-isolation'));
  });

  it('treats an absent unverified flag the same as true — never as a confirmed build (fix round 2, Important 2)', async () => {
    // Exactly the crash-recovery shape: run.ts's own reattach() (not the routine
    // persisted-result path) has no channel to carry preflight's unverified flag at all, so it
    // arrives as `undefined`, not `false`. Silence must not read as "confirmed".
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r1', bundles: [{ runId: 'p1', bundleHash: 'h1' }], events: [],
    };
    mockLoadkitBenchmark({
      reattach: vi.fn(async () => ({ status: 'resolved', outcome, gameSlug: 'alien-isolation' })), // no `unverified` field at all
    });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    expect(await screen.findByText(/unverified \(or unconfirmable\) installed build/i)).toBeTruthy();
  });

  describe('a result is never a dead end (final review, Critical 2)', () => {
    const RESULT: BenchmarkOutcome = {
      kind: 'success', runId: 'r1', bundles: [{ runId: 'p1', bundleHash: 'h1' }], events: [],
    };

    it('THE PROOF: a start affordance is offered again after a result has been shown', async () => {
      // Before this fix, the mailbox served the same result on every mount and the start button
      // only ever rendered from 'idle' — so a single-game user could never benchmark again, and
      // the acceptance gate for repeat runs against an SSH baseline was impossible to execute.
      mockLoadkitBenchmark({
        reattach: vi.fn(async () => ({ status: 'resolved', outcome: RESULT, unverified: false, gameSlug: 'alien-isolation' })),
      });
      render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);

      // The result really is showing, and there is no start affordance while it does.
      await screen.findByText('h1');
      expect(screen.queryByRole('button', { name: /start benchmark/i })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /run again/i }));

      expect(await screen.findByRole('button', { name: /start benchmark/i })).toBeTruthy();
      // ...and it actually starts a run, rather than being a button back into the same result.
      fireEvent.click(screen.getByRole('button', { name: /start benchmark/i }));
      await waitFor(() => expect((window as any).loadkit.benchmark.start).toHaveBeenCalledWith('alien-isolation'));
    });

    it('clears the persisted mailbox for THIS game so a later mount is not re-pinned to the same result', async () => {
      const dismissResult = vi.fn(async () => undefined);
      mockLoadkitBenchmark({
        reattach: vi.fn(async () => ({ status: 'resolved', outcome: RESULT, unverified: false, gameSlug: 'alien-isolation' })),
        dismissResult,
      });
      render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: /run again/i }));
      // Scoped to this game — one mailbox is shared across every game, so an unscoped clear would
      // throw away another game's waiting evidence.
      expect(dismissResult).toHaveBeenCalledWith('alien-isolation');
    });

    it('still returns to a startable state when the dismiss IPC rejects — the mailbox is a convenience, not the gate', async () => {
      mockLoadkitBenchmark({
        reattach: vi.fn(async () => ({ status: 'resolved', outcome: RESULT, unverified: false, gameSlug: 'alien-isolation' })),
        dismissResult: vi.fn(async () => { throw new Error('EACCES'); }),
      });
      render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: /run again/i }));
      expect(await screen.findByRole('button', { name: /start benchmark/i })).toBeTruthy();
    });

    it('offers Run again on a non-success result too — an unknown outcome must not strand the user either', async () => {
      mockLoadkitBenchmark({
        reattach: vi.fn(async () => ({ status: 'resolved', outcome: { kind: 'unknown' }, gameSlug: 'alien-isolation' })),
      });
      render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
      await screen.findByText(/no result could be determined/i);
      expect(screen.getByRole('button', { name: /run again/i })).toBeTruthy();
    });

    it('survives a preload with no dismissResult at all (an older build) rather than throwing', async () => {
      mockLoadkitBenchmark({
        reattach: vi.fn(async () => ({ status: 'resolved', outcome: RESULT, gameSlug: 'alien-isolation' })),
      });
      delete (window as any).loadkit.benchmark.dismissResult;
      render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: /run again/i }));
      expect(await screen.findByRole('button', { name: /start benchmark/i })).toBeTruthy();
    });
  });

  it('only an EXPLICIT unverified:false suppresses the uncertainty notice', async () => {
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r1', bundles: [{ runId: 'p1', bundleHash: 'h1' }], events: [],
    };
    mockLoadkitBenchmark({
      reattach: vi.fn(async () => ({ status: 'resolved', outcome, unverified: false, gameSlug: 'alien-isolation' })),
    });
    render(<Benchmark target={TARGET} gameName="Alien: Isolation" onBack={vi.fn()} />);
    await screen.findByText('h1');
    expect(screen.queryByText(/unverified/i)).toBeNull();
  });
});
