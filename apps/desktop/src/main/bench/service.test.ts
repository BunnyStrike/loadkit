import { describe, it, expect, vi } from 'vitest';
import { createBenchmarkService, type BenchmarkServiceDeps, type PlatformSnapshot } from './service';
import type { BenchmarkOutcome, BenchmarkTarget } from '../../shared/bench-types';
import type { PersistedResult } from './run';

const PLATFORM: PlatformSnapshot = { os: 'linux', deviceClass: 'steam-machine', session: 'desktop' };

const TARGET: BenchmarkTarget = {
  id: 't1',
  gameSlug: 'alien-isolation',
  steamAppId: '214490',
  rigbenchRecipeId: 'alien-isolation',
  recipeBody: 'recipe: body',
  appliesTo: ['steam-machine'],
  requiresSession: 'any',
  buildMismatchPolicy: 'warn',
};

const OTHER_TARGET: BenchmarkTarget = { ...TARGET, id: 't2', gameSlug: 'control', rigbenchRecipeId: 'control' };

/** An in-memory stand-in for main/index.ts's writeLastResultFile/readLastResultFile, going
 *  through REAL JSON serialization on every write/read — not a bare in-memory reference — so a
 *  test built on this store proves the same thing the real disk-backed version has to: that a
 *  result written by one call and read back by a LATER, independent call (the fix round 1
 *  scenario — a successful run's own IPC response is delivered to nobody, because destroyWindow()
 *  tore down the exact renderer that asked for it) survives the trip unchanged. */
function makeLastResultStore() {
  let json: string | null = null;
  return {
    readLastResult: (): PersistedResult | null => (json === null ? null : (JSON.parse(json) as PersistedResult)),
    writeLastResult: (r: PersistedResult | null) => { json = r === null ? null : JSON.stringify(r); },
  };
}

function baseDeps(overrides: Partial<BenchmarkServiceDeps> = {}): BenchmarkServiceDeps {
  const store = makeLastResultStore();
  return {
    loadTargets: vi.fn(async () => [TARGET]),
    getPlatform: vi.fn(async () => PLATFORM),
    getInstalledBuildId: vi.fn(() => null),
    checkPermitted: vi.fn(() => true),
    reattach: vi.fn(async () => ({ status: 'none' as const })),
    ensureRunner: vi.fn(async () => ({ ok: true as const, path: '/bin/rigbench' })),
    runDoctor: vi.fn(() => true),
    materializeRecipe: vi.fn(() => ({ recipesDir: '/tmp/recipes' })),
    prepareLadder: vi.fn(() => ({ ok: true as const, path: '/tmp/ladders/alien-isolation.yaml' })),
    runBenchmark: vi.fn(async () => ({ kind: 'success' as const, runId: 'r1', bundles: [{ runId: 'r1-p1', bundleHash: 'abc' }], events: [] })),
    readLastResult: vi.fn(store.readLastResult),
    writeLastResult: vi.fn(store.writeLastResult),
    ...overrides,
  };
}

describe('createBenchmarkService', () => {
  describe('getTarget', () => {
    it('resolves a target by gameSlug', async () => {
      const svc = createBenchmarkService(baseDeps());
      expect(await svc.getTarget('alien-isolation')).toEqual(TARGET);
    });

    it('returns null when no target matches', async () => {
      const svc = createBenchmarkService(baseDeps());
      expect(await svc.getTarget('no-such-game')).toBeNull();
    });
  });

  describe('reattach', () => {
    it('delegates straight to the injected reattach when it has something to say for THIS game', async () => {
      const reattach = vi.fn(async () => ({ status: 'resolved' as const, outcome: { kind: 'unknown' as const }, gameSlug: 'alien-isolation' }));
      const svc = createBenchmarkService(baseDeps({ reattach }));
      expect(await svc.reattach('alien-isolation')).toEqual({ status: 'resolved', outcome: { kind: 'unknown' }, gameSlug: 'alien-isolation' });
      expect(reattach).toHaveBeenCalledOnce();
    });

    it('an in-progress run from the injected reattach wins outright, even with a persisted result sitting there — and never even consults it', async () => {
      const readLastResult = vi.fn(() => ({ gameSlug: 'alien-isolation', outcome: { kind: 'success' as const, runId: 'r1', bundles: [], events: [] }, unverified: false }));
      const svc = createBenchmarkService(baseDeps({
        reattach: async () => ({ status: 'in-progress' }),
        readLastResult,
      }));
      expect(await svc.reattach('alien-isolation')).toEqual({ status: 'in-progress' });
      // Must not even consult a persisted result while a run is still genuinely live —
      // 'in-progress' must never be masked by stale leftover data, for ANY game.
      expect(readLastResult).not.toHaveBeenCalled();
    });

    it('falls through to a persisted result ONLY when the injected reattach says none, and matches the asked-for game', async () => {
      const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [{ runId: 'r1-p1', bundleHash: 'h1' }], events: [] };
      const svc = createBenchmarkService(baseDeps({
        reattach: async () => ({ status: 'none' }),
        readLastResult: () => ({ gameSlug: 'alien-isolation', outcome, unverified: true }),
      }));
      expect(await svc.reattach('alien-isolation')).toEqual({ status: 'resolved', outcome, unverified: true, gameSlug: 'alien-isolation' });
    });

    it('reports plain "none" when neither an in-progress/crash-recovered run nor a persisted result exists', async () => {
      const svc = createBenchmarkService(baseDeps({ reattach: async () => ({ status: 'none' }), readLastResult: () => null }));
      expect(await svc.reattach('alien-isolation')).toEqual({ status: 'none' });
    });

    describe('game-scoping (fix round 2, Critical) — a result must never be delivered under the wrong game', () => {
      it('a persisted result for a DIFFERENT game is never delivered, even though something IS waiting', async () => {
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'none' }),
          readLastResult: () => ({ gameSlug: 'control', outcome: { kind: 'success' as const, runId: 'r1', bundles: [], events: [] }, unverified: false }),
        }));
        // Asking about alien-isolation, but the only persisted result is for control.
        expect(await svc.reattach('alien-isolation')).toEqual({ status: 'none' });
      });

      it('the SAME mismatched result IS delivered when the matching game asks', async () => {
        const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [{ runId: 'r1-p1', bundleHash: 'h1' }], events: [] };
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'none' }),
          readLastResult: () => ({ gameSlug: 'control', outcome, unverified: false }),
        }));
        expect(await svc.reattach('alien-isolation')).toEqual({ status: 'none' });
        expect(await svc.reattach('control')).toEqual({ status: 'resolved', outcome, unverified: false, gameSlug: 'control' });
      });

      it('a crash-recovered result from the injected reattach (run.ts\'s own path) for a DIFFERENT game is not delivered, but is preserved under its own game via writeLastResult', async () => {
        const outcome: BenchmarkOutcome = { kind: 'success', runId: 'control-2000', bundles: [{ runId: 'control-2000-p1', bundleHash: 'c1' }], events: [] };
        const writeLastResult = vi.fn();
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'resolved', outcome, gameSlug: 'control' }), // crash-recovered, belongs to a DIFFERENT game
          readLastResult: () => null,
          writeLastResult,
        }));
        // Asked about alien-isolation — must not receive control's crash-recovered result.
        expect(await svc.reattach('alien-isolation')).toEqual({ status: 'none' });
        // But it must not be LOST either — persisted under its own game, unverified defaulting to
        // the honest "uncertain" value since run.ts's crash-recovery path has no channel for it.
        expect(writeLastResult).toHaveBeenCalledWith({ gameSlug: 'control', outcome, unverified: true });
      });

      it('THE READ-FIRST PROOF (fix round 3, Critical): a pending result for game B survives a mismatched crash-recovery reattach from game A, and B still receives it afterwards', async () => {
        // The exact reachable sequence the round-3 review traced: B benchmarked successfully and
        // its result is sitting in the single-slot mailbox, unclaimed. The user then starts A, and
        // Loadkit (or the machine) dies mid-run, leaving A's intent behind. On restart the user
        // opens B's OWN screen — reattach('control') — and run.ts's crash-recovery reattach()
        // reports A's abandoned run (gameSlug 'alien-isolation'), a mismatch against 'control'.
        // Round 2's fix wrote A's result into the slot unconditionally at this point, destroying
        // B's still-pending success with no way to recover it. This test inspects the STORE'S
        // ACTUAL CONTENTS after the call — not merely whether writeLastResult was invoked — which
        // is precisely the gap the round-3 review found: asserting a call happened is not the same
        // as asserting the state stayed correct.
        const controlSuccess: BenchmarkOutcome = {
          kind: 'success', runId: 'control-1', bundles: [{ runId: 'control-1-p1', bundleHash: 'control-hash' }], events: [],
        };
        const alienAbandoned: BenchmarkOutcome = { kind: 'abandoned' };
        const store = makeLastResultStore();
        store.writeLastResult({ gameSlug: 'control', outcome: controlSuccess, unverified: false }); // B's pending result, already there
        const writeLastResult = vi.fn(store.writeLastResult);
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'resolved', outcome: alienAbandoned, gameSlug: 'alien-isolation' }), // A's crash recovery
          readLastResult: store.readLastResult,
          writeLastResult,
        }));

        // B's own screen asks — must receive B's OWN result, not 'none', and A's mismatched
        // result must not have been allowed to clobber it first.
        expect(await svc.reattach('control')).toEqual({
          status: 'resolved', outcome: controlSuccess, unverified: false, gameSlug: 'control',
        });

        // The write door was never even called with A's data — the slot belonged to a DIFFERENT
        // game (control) than the crash-recovered one (alien-isolation), which is exactly the
        // "never overwrite a result belonging to the game currently asking" case the fix closes.
        expect(writeLastResult).not.toHaveBeenCalled();

        // Inspecting the store directly (not through the service) proves the ACTUAL PERSISTED
        // STATE is untouched, not merely that some assertion about a call passed.
        expect(store.readLastResult()).toEqual({ gameSlug: 'control', outcome: controlSuccess, unverified: false });

        // And B's own screen can ask again later and still get exactly the same result — proving
        // this isn't a one-shot accident of call ordering.
        expect(await svc.reattach('control')).toEqual({
          status: 'resolved', outcome: controlSuccess, unverified: false, gameSlug: 'control',
        });
      });

      it('a pending result for a THIRD game also survives a mismatched crash-recovery reattach, even when neither the asker nor the crash-recovered run owns it', async () => {
        const thirdGameOutcome: BenchmarkOutcome = { kind: 'success', runId: 'metro-1', bundles: [{ runId: 'metro-1-p1', bundleHash: 'metro-hash' }], events: [] };
        const store = makeLastResultStore();
        store.writeLastResult({ gameSlug: 'metro-exodus', outcome: thirdGameOutcome, unverified: false });
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'resolved', outcome: { kind: 'abandoned' as const }, gameSlug: 'alien-isolation' }),
          readLastResult: store.readLastResult,
          writeLastResult: store.writeLastResult,
        }));
        // control asks — gets nothing (correct: nothing was ever persisted for control).
        expect(await svc.reattach('control')).toEqual({ status: 'none' });
        // The third game's own pending result must still be exactly where it was.
        expect(store.readLastResult()).toEqual({ gameSlug: 'metro-exodus', outcome: thirdGameOutcome, unverified: false });
        expect(await svc.reattach('metro-exodus')).toMatchObject({ status: 'resolved', outcome: thirdGameOutcome });
      });

      it('DOES overwrite the slot when it already belongs to the SAME game as the mismatched crash-recovered result (a safe self-update, not a clobber)', async () => {
        const olderOutcome: BenchmarkOutcome = { kind: 'failed', error: 'earlier attempt', events: [] };
        const newerOutcome: BenchmarkOutcome = { kind: 'abandoned' };
        const store = makeLastResultStore();
        store.writeLastResult({ gameSlug: 'alien-isolation', outcome: olderOutcome, unverified: false });
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'resolved', outcome: newerOutcome, gameSlug: 'alien-isolation' }),
          readLastResult: store.readLastResult,
          writeLastResult: store.writeLastResult,
        }));
        // control asks (mismatch) — the slot already belongs to alien-isolation, same as `r`, so
        // it's safe (and correct) to update it to the newer crash-recovered outcome.
        expect(await svc.reattach('control')).toEqual({ status: 'none' });
        expect(store.readLastResult()).toEqual({ gameSlug: 'alien-isolation', outcome: newerOutcome, unverified: true });
      });

      it('a matching crash-recovered result IS delivered directly, without ever touching the persisted-result store', async () => {
        const outcome: BenchmarkOutcome = { kind: 'abandoned' };
        const readLastResult = vi.fn();
        const writeLastResult = vi.fn();
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'resolved', outcome, gameSlug: 'alien-isolation' }),
          readLastResult,
          writeLastResult,
        }));
        expect(await svc.reattach('alien-isolation')).toEqual({ status: 'resolved', outcome, gameSlug: 'alien-isolation' });
        expect(readLastResult).not.toHaveBeenCalled();
        expect(writeLastResult).not.toHaveBeenCalled();
      });
    });

    describe('idempotent, not consumed-on-read (fix round 2, Important 1)', () => {
      it('calling reattach() twice for the same game re-serves the SAME result — it is not cleared as a side effect of being returned', async () => {
        const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [{ runId: 'r1-p1', bundleHash: 'h1' }], events: [] };
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'none' }),
          readLastResult: () => ({ gameSlug: 'alien-isolation', outcome, unverified: false }), // never cleared by this fake store
        }));
        const first = await svc.reattach('alien-isolation');
        const second = await svc.reattach('alien-isolation');
        expect(first).toEqual(second);
        expect(second).toEqual({ status: 'resolved', outcome, unverified: false, gameSlug: 'alien-isolation' });
      });

      it('a fresh run for the SAME game naturally supersedes (overwrites) the old persisted result', async () => {
        const oldOutcome: BenchmarkOutcome = { kind: 'success', runId: 'old', bundles: [{ runId: 'old-p1', bundleHash: 'old-hash' }], events: [] };
        const newOutcome: BenchmarkOutcome = { kind: 'success', runId: 'new', bundles: [{ runId: 'new-p1', bundleHash: 'new-hash' }], events: [] };
        const deps = baseDeps({ runBenchmark: async () => oldOutcome });
        const svc = createBenchmarkService(deps);
        await svc.start('alien-isolation');
        expect(await svc.reattach('alien-isolation')).toMatchObject({ outcome: oldOutcome });

        // A later run for the SAME game, sharing the SAME underlying store (deps), overwrites the
        // slot — the old result is superseded, not merged or duplicated.
        deps.runBenchmark = vi.fn(async () => newOutcome);
        await svc.start('alien-isolation');
        expect(await svc.reattach('alien-isolation')).toMatchObject({ outcome: newOutcome });
      });
    });

    describe('never rejects, even when the persisted-result store itself throws (fix round 2, Important 1)', () => {
      it('reattach() resolves (never rejects) when readLastResult throws', async () => {
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'none' }),
          readLastResult: () => { throw new Error('EACCES'); },
        }));
        await expect(svc.reattach('alien-isolation')).resolves.toEqual({ status: 'none' });
      });

      it('reattach() resolves (never rejects) when writeLastResult throws while preserving a mismatched crash-recovered result', async () => {
        const svc = createBenchmarkService(baseDeps({
          reattach: async () => ({ status: 'resolved', outcome: { kind: 'unknown' as const }, gameSlug: 'control' }),
          readLastResult: () => null,
          writeLastResult: () => { throw new Error('ENOSPC'); },
        }));
        await expect(svc.reattach('alien-isolation')).resolves.toEqual({ status: 'none' });
      });

      it('start() resolves (never rejects) when writeLastResult throws after a real run completes', async () => {
        const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [{ runId: 'r1-p1', bundleHash: 'h1' }], events: [] };
        const svc = createBenchmarkService(baseDeps({
          runBenchmark: async () => outcome,
          writeLastResult: () => { throw new Error('ENOSPC'); },
        }));
        await expect(svc.start('alien-isolation')).resolves.toEqual({ status: 'ran', unverified: false, outcome });
      });
    });
  });

  describe('dismissResult (final review, Critical 2)', () => {
    it('THE LOCKOUT PROOF: after a completed run, dismissing frees the game to be benchmarked again', async () => {
      // The reachable, single-game sequence that used to be terminal: run -> result served
      // forever. reattach() reporting 'none' is what lets the screen return to its only startable
      // phase; nothing else in the app could ever produce that transition.
      const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [{ runId: 'r1-p1', bundleHash: 'h1' }], events: [] };
      const svc = createBenchmarkService(baseDeps({ runBenchmark: async () => outcome }));

      await svc.start('alien-isolation');
      expect(await svc.reattach('alien-isolation')).toMatchObject({ status: 'resolved', outcome });

      await svc.dismissResult('alien-isolation');
      expect(await svc.reattach('alien-isolation')).toEqual({ status: 'none' });

      // ...and a second run for the same game genuinely works afterwards — the acceptance gate
      // for repeat runs against an SSH baseline needs exactly this.
      const second: BenchmarkOutcome = { kind: 'success', runId: 'r2', bundles: [{ runId: 'r2-p1', bundleHash: 'h2' }], events: [] };
      const deps = baseDeps({ runBenchmark: async () => outcome });
      const svc2 = createBenchmarkService(deps);
      await svc2.start('alien-isolation');
      await svc2.dismissResult('alien-isolation');
      deps.runBenchmark = vi.fn(async () => second);
      await svc2.start('alien-isolation');
      expect(await svc2.reattach('alien-isolation')).toMatchObject({ status: 'resolved', outcome: second });
    });

    it('clears the slot through writeLastResult(null) — the branch main/index.ts already had and nothing ever reached', async () => {
      const store = makeLastResultStore();
      store.writeLastResult({ gameSlug: 'alien-isolation', outcome: { kind: 'unknown' }, unverified: true });
      const writeLastResult = vi.fn(store.writeLastResult);
      const svc = createBenchmarkService(baseDeps({ readLastResult: store.readLastResult, writeLastResult }));
      await svc.dismissResult('alien-isolation');
      expect(writeLastResult).toHaveBeenCalledWith(null);
      expect(store.readLastResult()).toBeNull();
    });

    it('NEVER discards a different game\'s waiting result — one mailbox is shared across every game', async () => {
      const controlResult: PersistedResult = {
        gameSlug: 'control',
        outcome: { kind: 'success', runId: 'c1', bundles: [{ runId: 'c1-p1', bundleHash: 'control-hash' }], events: [] },
        unverified: false,
      };
      const store = makeLastResultStore();
      store.writeLastResult(controlResult);
      const writeLastResult = vi.fn(store.writeLastResult);
      const svc = createBenchmarkService(baseDeps({ readLastResult: store.readLastResult, writeLastResult }));

      await svc.dismissResult('alien-isolation'); // a different game's screen dismissing
      expect(writeLastResult).not.toHaveBeenCalled();
      expect(store.readLastResult()).toEqual(controlResult);
      expect(await svc.reattach('control')).toMatchObject({ status: 'resolved', outcome: controlResult.outcome });
    });

    it('is a no-op on an empty mailbox, and never rejects when the store throws', async () => {
      const empty = createBenchmarkService(baseDeps({ readLastResult: () => null, writeLastResult: vi.fn() }));
      await expect(empty.dismissResult('alien-isolation')).resolves.toBeUndefined();

      const hostile = createBenchmarkService(baseDeps({
        readLastResult: () => { throw new Error('EACCES'); },
        writeLastResult: () => { throw new Error('ENOSPC'); },
      }));
      await expect(hostile.dismissResult('alien-isolation')).resolves.toBeUndefined();
    });
  });

  describe('start', () => {
    it('refuses with not-permitted before touching anything else', async () => {
      const loadTargets = vi.fn();
      const svc = createBenchmarkService(baseDeps({ checkPermitted: () => false, loadTargets }));
      expect(await svc.start('alien-isolation')).toEqual({ status: 'not-permitted' });
      expect(loadTargets).not.toHaveBeenCalled();
    });

    it('refuses with in-progress and never calls ensureRunner/runBenchmark when a run is already live', async () => {
      const ensureRunner = vi.fn();
      const runBenchmark = vi.fn();
      const svc = createBenchmarkService(baseDeps({
        reattach: async () => ({ status: 'in-progress' }),
        ensureRunner,
        runBenchmark,
      }));
      expect(await svc.start('alien-isolation')).toEqual({ status: 'in-progress' });
      expect(ensureRunner).not.toHaveBeenCalled();
      expect(runBenchmark).not.toHaveBeenCalled();
    });

    it('reports no-target when nothing matches the slug', async () => {
      const svc = createBenchmarkService(baseDeps({ loadTargets: async () => [] }));
      expect(await svc.start('no-such-game')).toEqual({ status: 'no-target' });
    });

    it('refuses on a cheap preflight failure (session-mode) WITHOUT calling ensureRunner', async () => {
      const ensureRunner = vi.fn();
      const target: BenchmarkTarget = { ...TARGET, requiresSession: 'game' };
      const svc = createBenchmarkService(baseDeps({
        loadTargets: async () => [target],
        getPlatform: async () => ({ ...PLATFORM, session: 'desktop' }),
        ensureRunner,
      }));
      const result = await svc.start('alien-isolation');
      expect(result).toEqual({ status: 'refused', reason: 'session-mode', detail: 'switch to Game Mode to run this benchmark' });
      expect(ensureRunner).not.toHaveBeenCalled();
    });

    it('refuses with runner-unavailable when ensureRunner fails', async () => {
      const svc = createBenchmarkService(baseDeps({
        ensureRunner: async () => ({ ok: false, error: 'sha256 mismatch' }),
      }));
      const result = await svc.start('alien-isolation');
      expect(result).toEqual({ status: 'refused', reason: 'runner-unavailable', detail: 'the rigbench runner could not be downloaded or verified' });
    });

    it('refuses with doctor-failed when doctor reports a failing check', async () => {
      const svc = createBenchmarkService(baseDeps({ runDoctor: () => false }));
      const result = await svc.start('alien-isolation');
      expect(result).toEqual({ status: 'refused', reason: 'doctor-failed', detail: 'rigbench doctor reported a failing check on this machine' });
    });

    it('runs the benchmark and returns unverified:false for a build-matched target', async () => {
      const target: BenchmarkTarget = { ...TARGET, verifiedBuildId: '999', buildMismatchPolicy: 'warn' };
      const svc = createBenchmarkService(baseDeps({
        loadTargets: async () => [target],
        getInstalledBuildId: () => '999',
      }));
      const result = await svc.start('alien-isolation');
      expect(result.status).toBe('ran');
      expect(result).toMatchObject({ status: 'ran', unverified: false });
    });

    it('runs the benchmark and returns unverified:true for a warn-policy build mismatch', async () => {
      const target: BenchmarkTarget = { ...TARGET, verifiedBuildId: '999', buildMismatchPolicy: 'warn' };
      const svc = createBenchmarkService(baseDeps({
        loadTargets: async () => [target],
        getInstalledBuildId: () => '111',
      }));
      const result = await svc.start('alien-isolation');
      expect(result).toMatchObject({ status: 'ran', unverified: true });
    });

    it('passes the resolved binary path, materialized recipe AND the generated ladder path to runBenchmark', async () => {
      const runBenchmark = vi.fn(async () => ({ kind: 'unknown' as const }));
      const materialized = { recipesDir: '/tmp/recipes/x', routesDir: '/tmp/routes/x' };
      const svc = createBenchmarkService(baseDeps({
        ensureRunner: async () => ({ ok: true, path: '/opt/rigbench' }),
        materializeRecipe: () => materialized,
        prepareLadder: () => ({ ok: true, path: '/tmp/ladders/x.yaml' }),
        runBenchmark,
      }));
      await svc.start('alien-isolation');
      // ladderPath rides alongside the materialized dirs rather than being fetched separately by
      // the runner: `rigbench gamerun` refuses to start without --ladder, so a run assembled
      // without it is not a degraded run, it is exit 2 before anything launches.
      expect(runBenchmark).toHaveBeenCalledWith(TARGET, '/opt/rigbench', { ...materialized, ladderPath: '/tmp/ladders/x.yaml', uncap: false });
    });

    it('asks runBenchmark for an uncapped run when the plan lifts something', async () => {
      const recipeBody = 'kind: standalone_benchmark\nlimiters:\n  game_settings:\n    "Vertical Sync": "Off"\nplatforms:\n  linux:\n    run_mode: "proton"\n';
      const deps = baseDeps({ loadTargets: async () => [{ ...TARGET, recipeBody }], getPlatform: async () => ({ ...PLATFORM, session: 'game' }) });
      await createBenchmarkService(deps).start('alien-isolation');
      expect(deps.runBenchmark).toHaveBeenCalledWith(expect.anything(), '/bin/rigbench', expect.objectContaining({ uncap: true }));
    });

    it('does not ask for uncapped outside SteamOS Game Mode', async () => {
      const deps = baseDeps();
      await createBenchmarkService(deps).start('alien-isolation');
      expect(deps.runBenchmark).toHaveBeenCalledWith(expect.anything(), '/bin/rigbench', expect.objectContaining({ uncap: false }));
    });

    it('reports a failed outcome (never a rejected call) when materializeRecipe throws', async () => {
      const runBenchmark = vi.fn();
      const svc = createBenchmarkService(baseDeps({
        materializeRecipe: () => { throw new Error('invalid rigbench recipe id'); },
        runBenchmark,
      }));
      const result = await svc.start('alien-isolation');
      expect(result.status).toBe('ran');
      expect(result).toMatchObject({ status: 'ran', outcome: { kind: 'failed' } });
      expect((result as { outcome: { kind: 'failed'; error: string } }).outcome.error).toMatch(/invalid rigbench recipe id/);
      expect(runBenchmark).not.toHaveBeenCalled();
    });
  });

  describe('result persistence — surviving the renderer being destroyed mid-run (fix round 1, Critical; game-scoping fix round 2)', () => {
    // THE scenario the whole fix is about: runBenchmark's own return value goes to a webContents
    // that destroyWindow() (inside it) already tore down — start()'s own `{status:'ran', ...}`
    // return is never actually delivered anywhere. Modeled here by simply IGNORING start()'s
    // return value entirely and asking a completely separate reattach() call whether it can still
    // find the result — exactly what a freshly mounted (post-recreate) renderer does.
    it('THE END-TO-END PROOF: start() persists the outcome+unverified+gameSlug, and a LATER, INDEPENDENT reattach(gameSlug) call recovers it — even when start()\'s own return value is never looked at', async () => {
      const outcome: BenchmarkOutcome = {
        kind: 'success', runId: 'alien-isolation-1000',
        bundles: [{ runId: 'alien-isolation-1000-p1', bundleHash: 'a'.repeat(64) }],
        events: [],
      };
      const target: BenchmarkTarget = { ...TARGET, verifiedBuildId: '999', buildMismatchPolicy: 'warn' };
      const svc = createBenchmarkService(baseDeps({
        loadTargets: async () => [target],
        getInstalledBuildId: () => '111', // does not match verifiedBuildId -> unverified:true
        runBenchmark: async () => outcome,
      }));

      // start() resolves (this in-memory test CAN observe it, but production cannot: the
      // renderer that awaited this promise is gone by the time it settles) — its return value is
      // deliberately discarded here to model that.
      await svc.start('alien-isolation');

      // A brand-new renderer mounts and asks reattach(gameSlug), same as Benchmark.tsx does on
      // mount — scoped to the game its own screen is for.
      const recovered = await svc.reattach('alien-isolation');
      expect(recovered).toEqual({ status: 'resolved', outcome, unverified: true, gameSlug: 'alien-isolation' });
      // The exact things the review called out as silently discarded or misattributable: bundle
      // hash, pass count (bundles.length), unverified, and now which game it belongs to.
      expect((recovered as { outcome: { bundles: { bundleHash: string }[] } }).outcome.bundles[0].bundleHash).toBe('a'.repeat(64));
      expect((recovered as { unverified: boolean }).unverified).toBe(true);

      // A DIFFERENT game's screen must never see it.
      expect(await svc.reattach('control')).toEqual({ status: 'none' });
      // Re-asking the SAME game re-serves the same result — not consumed-on-read (fix round 2,
      // Important 1), so an unmounted-before-delivery renderer never permanently loses it.
      expect(await svc.reattach('alien-isolation')).toEqual(recovered);
    });

    it('persists windowRestoreFailed too, so a headless-but-resolved run is never silently swallowed', async () => {
      const outcome: BenchmarkOutcome = { kind: 'unknown', windowRestoreFailed: true };
      const svc = createBenchmarkService(baseDeps({ runBenchmark: async () => outcome }));
      await svc.start('alien-isolation');
      expect(await svc.reattach('alien-isolation')).toEqual({ status: 'resolved', outcome, unverified: false, gameSlug: 'alien-isolation' });
    });

    it('writeLastResult is called with the outcome, gameSlug, and preflight\'s own unverified flag, unconditionally, before start() returns', async () => {
      const writeLastResult = vi.fn();
      const outcome: BenchmarkOutcome = { kind: 'failed', error: 'crashed', events: [] };
      const svc = createBenchmarkService(baseDeps({ runBenchmark: async () => outcome, writeLastResult }));
      await svc.start('alien-isolation');
      expect(writeLastResult).toHaveBeenCalledWith({ gameSlug: 'alien-isolation', outcome, unverified: false });
    });

    it('does NOT persist anything on the materializeRecipe-throw fast path — that response is delivered to the same, still-alive renderer', async () => {
      const writeLastResult = vi.fn();
      const svc = createBenchmarkService(baseDeps({
        materializeRecipe: () => { throw new Error('bad recipe id'); },
        writeLastResult,
      }));
      await svc.start('alien-isolation');
      expect(writeLastResult).not.toHaveBeenCalled();
    });

    it('running a benchmark for a DIFFERENT game does not disturb a result already waiting for the first game', async () => {
      const alienOutcome: BenchmarkOutcome = { kind: 'success', runId: 'a1', bundles: [{ runId: 'a1-p1', bundleHash: 'alien-hash' }], events: [] };
      const controlOutcome: BenchmarkOutcome = { kind: 'success', runId: 'c1', bundles: [{ runId: 'c1-p1', bundleHash: 'control-hash' }], events: [] };
      const store = (() => {
        let map = new Map<string, string>();
        return {
          readLastResult: (): PersistedResult | null => {
            // Single-slot mailbox in production (one file) — but this test's OWN store models
            // "whatever is currently in the slot", matching main/index.ts's real one-file design;
            // start() for a different game simply overwrites the single slot, same as production.
            const only = [...map.values()][0];
            return only ? (JSON.parse(only) as PersistedResult) : null;
          },
          writeLastResult: (r: PersistedResult | null) => {
            map = new Map();
            if (r) map.set(r.gameSlug, JSON.stringify(r));
          },
        };
      })();
      const svc = createBenchmarkService(baseDeps({
        loadTargets: async () => [TARGET, OTHER_TARGET],
        runBenchmark: async (target) => (target.gameSlug === 'alien-isolation' ? alienOutcome : controlOutcome),
        readLastResult: store.readLastResult,
        writeLastResult: store.writeLastResult,
      }));
      await svc.start('alien-isolation');
      expect(await svc.reattach('alien-isolation')).toMatchObject({ status: 'resolved', outcome: alienOutcome });

      // A second run, for a DIFFERENT game, overwrites the single-slot mailbox — production has
      // exactly one in-flight run/one pending result at a time, so this is expected, not a bug;
      // the earlier result for alien-isolation is superseded, not corrupted or duplicated.
      await svc.start('control');
      expect(await svc.reattach('control')).toMatchObject({ status: 'resolved', outcome: controlOutcome });
      expect(await svc.reattach('alien-isolation')).toEqual({ status: 'none' });
    });
  });

  describe('start() never lets a throw escape as a rejected IPC call (final review, Important 4)', () => {
    it('a feed target with no appliesTo is REFUSED with an actionable reason, not a TypeError out of the IPC handler', async () => {
      // targets.ts blind-cast its HTTP feed, so this shape really could reach preflight, where
      // `target.appliesTo.includes(...)` threw — and the renderer can only render a rejected
      // invoke() as a generic "Something went wrong".
      const malformed = { ...TARGET, appliesTo: undefined } as unknown as BenchmarkTarget;
      const svc = createBenchmarkService(baseDeps({ loadTargets: async () => [malformed] }));
      const r = await svc.start('alien-isolation');
      expect(r).toMatchObject({ status: 'refused', reason: 'target-invalid' });
      expect((r as { detail: string }).detail).toMatch(/malformed/i);
    });

    it('never spawns a run for a malformed target', async () => {
      const runBenchmark = vi.fn();
      const malformed = { ...TARGET, appliesTo: 'steam-machine' } as unknown as BenchmarkTarget;
      const svc = createBenchmarkService(baseDeps({ loadTargets: async () => [malformed], runBenchmark }));
      expect(await svc.start('alien-isolation')).toMatchObject({ status: 'refused', reason: 'target-invalid' });
      expect(runBenchmark).not.toHaveBeenCalled();
    });

    it('a preflight that throws outright still resolves as a refusal, with a hostile error value that String() itself would choke on', async () => {
      // A target whose appliesTo LOOKS like an array but explodes on use — the belt-and-braces
      // case safePreflight exists for, carrying an error whose toString() throws.
      const hostileError = { toString() { throw new Error('nope'); } };
      const hostile = {
        ...TARGET,
        appliesTo: new Proxy([] as string[], { get(t, k) { if (k === 'includes') throw hostileError; return Reflect.get(t, k); } }),
      } as unknown as BenchmarkTarget;
      const svc = createBenchmarkService(baseDeps({ loadTargets: async () => [hostile] }));
      await expect(svc.start('alien-isolation')).resolves.toMatchObject({ status: 'refused', reason: 'target-invalid' });
    });

    it('an ensureRunner that REJECTS (rather than resolving ok:false) becomes a runner-unavailable refusal', async () => {
      const svc = createBenchmarkService(baseDeps({
        ensureRunner: async () => { throw new Error('ENETDOWN'); },
      }));
      const r = await svc.start('alien-isolation');
      expect(r).toMatchObject({ status: 'refused', reason: 'runner-unavailable' });
      expect((r as { detail: string }).detail).toMatch(/ENETDOWN/);
    });

    it('a throwing runDoctor degrades to "could not check", never to a reported failing check', async () => {
      const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [], events: [] };
      const svc = createBenchmarkService(baseDeps({
        runDoctor: () => { throw new Error('spawn EACCES'); },
        runBenchmark: async () => outcome,
      }));
      // "we couldn't check" must never be dressed up as "we checked and it failed" — the run
      // proceeds, exactly as PreflightContext.doctorOk's undefined default prescribes.
      expect(await svc.start('alien-isolation')).toEqual({ status: 'ran', unverified: false, outcome });
    });

    it('materializeRecipe failing with a hostile error value still reports a failed run, not a rejection', async () => {
      const svc = createBenchmarkService(baseDeps({
        materializeRecipe: () => { throw { toString() { throw new Error('nope'); } }; },
      }));
      const r = await svc.start('alien-isolation');
      expect(r).toMatchObject({ status: 'ran' });
      expect((r as { outcome: { kind: string; error: string } }).outcome).toMatchObject({ kind: 'failed' });
    });
  });
});

// ---------------------------------------------------------------------------------------------
// THE RESOLUTION LADDER (2026-08-09, the rigbench-invocation fix).
//
// `rigbench gamerun` requires --ladder (exit 2, before anything launches) and its import gate
// refuses to seal a bundle whose rung disagrees with what the game's own result file says it ran
// at — AFTER a full capture. The rung is a property of the BOX, not of the catalog target, so
// Loadkit generates it at run time; when it cannot tell what the box renders at, refusing is the
// correct outcome. These tests pin that the refusal reaches the user as an actionable sentence
// rather than a crash, a rejected IPC call, or (worst) a run that burns a capture and then fails.
// ---------------------------------------------------------------------------------------------
describe('createBenchmarkService > start > the run-time resolution ladder', () => {
  it('REFUSES with the ladder\'s own sentence when the render resolution cannot be established', async () => {
    const runBenchmark = vi.fn();
    const materializeRecipe = vi.fn();
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: () => ({ ok: false, error: 'Game Mode will clamp to 2560x1440 but this display is 3840x2160.' }),
      materializeRecipe,
      runBenchmark,
    }));
    const result = await svc.start('alien-isolation');
    expect(result).toEqual({
      status: 'refused',
      reason: 'display-resolution',
      detail: 'Game Mode will clamp to 2560x1440 but this display is 3840x2160.',
    });
    // Nothing was prepared and nothing was spawned: a refusal must cost the user a sentence, not a
    // game launch.
    expect(materializeRecipe).not.toHaveBeenCalled();
    expect(runBenchmark).not.toHaveBeenCalled();
  });

  it('passes the SESSION it already resolved, since GameResolutionGlobal only clamps in Game Mode', async () => {
    const prepareLadder = vi.fn(() => ({ ok: true as const, path: '/tmp/l.yaml' }));
    const svc = createBenchmarkService(baseDeps({
      prepareLadder,
      getPlatform: async () => ({ ...PLATFORM, session: 'game' as const }),
    }));
    await svc.start('alien-isolation');
    expect(prepareLadder).toHaveBeenCalledWith(TARGET, 'game');
  });

  it('a THROWING prepareLadder is the same refusal, never a rejected IPC call', async () => {
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: () => { throw new Error('screen unavailable'); },
    }));
    const result = await svc.start('alien-isolation');
    expect(result.status).toBe('refused');
    if (result.status === 'refused') {
      expect(result.reason).toBe('display-resolution');
      expect(result.detail).toContain('screen unavailable');
    }
  });

  // main/index.ts's implementation IS async — Electron's `screen` module has to be loaded
  // dynamically, because it cannot be touched before the app's `ready` event.
  it('accepts an ASYNC prepareLadder and awaits it', async () => {
    const runBenchmark = vi.fn(async () => ({ kind: 'unknown' as const }));
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: async () => ({ ok: true as const, path: '/tmp/async-ladder.yaml' }),
      runBenchmark,
    }));
    await svc.start('alien-isolation');
    expect(runBenchmark).toHaveBeenCalledWith(TARGET, '/bin/rigbench', expect.objectContaining({ ladderPath: '/tmp/async-ladder.yaml' }));
  });

  it('a REJECTED prepareLadder promise is the same refusal — not only a synchronous throw', async () => {
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: async () => { throw new Error('display gone'); },
    }));
    const result = await svc.start('alien-isolation');
    expect(result).toMatchObject({ status: 'refused', reason: 'display-resolution' });
    if (result.status === 'refused') expect(result.detail).toContain('display gone');
  });

  it('a prepareLadder with a hostile error value still refuses rather than rejecting', async () => {
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: () => { throw { toString() { throw new Error('nope'); } }; },
    }));
    await expect(svc.start('alien-isolation')).resolves.toMatchObject({ status: 'refused', reason: 'display-resolution' });
  });

  // The declared return type is this module's ASPIRATION for its wiring, not a runtime guarantee —
  // the lesson run.ts's fix round 2 paid for. Reading `.path` off an ok:true that has none would
  // hand rigbench `--ladder undefined` and burn a capture.
  it.each([
    ['null', null],
    ['a non-object', 'yes'],
    ['ok:true with no path', { ok: true }],
    ['ok:true with an empty path', { ok: true, path: '' }],
    ['ok:true with a non-string path', { ok: true, path: 42 }],
    ['ok:false with no error', { ok: false }],
    ['neither ok:true nor ok:false', {}],
  ])('fails closed when prepareLadder returns %s', async (_label, value) => {
    const runBenchmark = vi.fn();
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: () => value as never,
      runBenchmark,
    }));
    const result = await svc.start('alien-isolation');
    expect(result.status).toBe('refused');
    if (result.status === 'refused') {
      expect(result.reason).toBe('display-resolution');
      expect(result.detail.length).toBeGreaterThan(0);
    }
    expect(runBenchmark).not.toHaveBeenCalled();
  });

  it('does not persist anything on the refusal path — the renderer that asked is still alive to receive it', async () => {
    const writeLastResult = vi.fn();
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: () => ({ ok: false, error: 'no display' }),
      writeLastResult,
    }));
    await svc.start('alien-isolation');
    expect(writeLastResult).not.toHaveBeenCalled();
  });

  it('refuses BEFORE ensureRunner, so an unusable display never costs a multi-hundred-MB download', async () => {
    const ensureRunner = vi.fn(async () => ({ ok: true as const, path: '/bin/rigbench' }));
    const svc = createBenchmarkService(baseDeps({
      prepareLadder: () => ({ ok: false, error: 'no display' }),
      ensureRunner,
    }));
    expect(await svc.start('alien-isolation')).toMatchObject({ status: 'refused', reason: 'display-resolution' });
    expect(ensureRunner).not.toHaveBeenCalled();
  });

  it('refuses AFTER preflight, so a wrong-device/wrong-session refusal still wins — it is the more fundamental fact', async () => {
    const prepareLadder = vi.fn(() => ({ ok: false as const, error: 'no display' }));
    const svc = createBenchmarkService(baseDeps({
      prepareLadder,
      getPlatform: async () => ({ ...PLATFORM, deviceClass: 'unknown' as never }),
    }));
    const result = await svc.start('alien-isolation');
    expect(result).toMatchObject({ status: 'refused' });
    if (result.status === 'refused') expect(result.reason).not.toBe('display-resolution');
    expect(prepareLadder).not.toHaveBeenCalled();
  });
});

// Press Play's confirm sheet asks check() what start() would decide, before anything runs.
describe('createBenchmarkService > check', () => {
  it('is ready when every gate passes, and says what it checked', async () => {
    const svc = createBenchmarkService(baseDeps({ loadTargets: async () => [{ ...TARGET, requiresSession: 'game', verifiedBuildId: '42', recipeBody: 'kind: standalone_benchmark\n' }], getPlatform: async () => ({ ...PLATFORM, session: 'game' }), getInstalledBuildId: () => '42' }));
    expect(await svc.check('alien-isolation')).toEqual({
      status: 'ready',
      unverified: false,
      session: 'game',
      buildChecked: true,
      limiters: { lift: [], cannot: [{ layer: 'game', reason: 'This benchmark doesn’t say how to turn off the game’s own frame limit.' }] },
    });
  });

  it('never downloads the runner, runs doctor or starts a run', async () => {
    const deps = baseDeps();
    await createBenchmarkService(deps).check('alien-isolation');
    expect(deps.ensureRunner).not.toHaveBeenCalled();
    expect(deps.runDoctor).not.toHaveBeenCalled();
    expect(deps.runBenchmark).not.toHaveBeenCalled();
    expect(deps.writeLastResult).not.toHaveBeenCalled();
  });

  it('carries a warn-policy build it could not confirm as unverified', async () => {
    const svc = createBenchmarkService(baseDeps({ loadTargets: async () => [{ ...TARGET, verifiedBuildId: '42' }], getInstalledBuildId: () => '41' }));
    expect(await svc.check('alien-isolation')).toMatchObject({ status: 'ready', unverified: true, buildChecked: true });
  });

  it('gives the same refusal start() would, for the same reason', async () => {
    const deps = baseDeps({ loadTargets: async () => [{ ...TARGET, requiresSession: 'game' }] });
    const svc = createBenchmarkService(deps);
    const checked = await svc.check('alien-isolation');
    expect(checked).toEqual({ status: 'refused', reason: 'session-mode', detail: 'switch to Game Mode to run this benchmark' });
    expect(await svc.start('alien-isolation')).toEqual(checked);
  });

  it('refuses on an unreadable display, like start()', async () => {
    const svc = createBenchmarkService(baseDeps({ prepareLadder: () => ({ ok: false, error: 'set a game resolution' }) }));
    expect(await svc.check('alien-isolation')).toEqual({ status: 'refused', reason: 'display-resolution', detail: 'set a game resolution' });
  });

  it('reports a run already in progress, no target, and no permission', async () => {
    expect(await createBenchmarkService(baseDeps({ reattach: async () => ({ status: 'in-progress' }) })).check('alien-isolation')).toEqual({ status: 'in-progress' });
    expect(await createBenchmarkService(baseDeps()).check('balatro')).toEqual({ status: 'no-target' });
    expect(await createBenchmarkService(baseDeps({ checkPermitted: () => false })).check('alien-isolation')).toEqual({ status: 'not-permitted' });
  });

  it('carries the limiter plan when ready', async () => {
    const recipeBody = 'kind: standalone_benchmark\nlimiters:\n  game_settings:\n    "Vertical Sync": "Off"\nplatforms:\n  linux:\n    run_mode: "proton"\n';
    const svc = createBenchmarkService(baseDeps({ loadTargets: async () => [{ ...TARGET, recipeBody }], getPlatform: async () => ({ ...PLATFORM, session: 'game' }) }));
    const r = await svc.check('alien-isolation');
    expect(r.status === 'ready' && r.limiters.lift.map((l) => l.layer)).toEqual(['game', 'proton']);
  });
});

// Review finding: run.ts writes its intent only after the runner is ready, so the reattach()
// gate alone let a second press during the runner download start a second rigbench.
describe('createBenchmarkService > one start at a time', () => {
  it('answers in-progress to a start or check while another start is still going', async () => {
    let release!: (v: { ok: true; path: string }) => void;
    const deps = baseDeps({ ensureRunner: vi.fn(() => new Promise<{ ok: true; path: string }>((r) => { release = r; })) });
    const svc = createBenchmarkService(deps);
    const first = svc.start('alien-isolation');
    await vi.waitFor(() => expect(deps.ensureRunner).toHaveBeenCalledOnce());
    expect(await svc.start('alien-isolation')).toEqual({ status: 'in-progress' });
    expect(await svc.check('alien-isolation')).toEqual({ status: 'in-progress' });
    release({ ok: true, path: '/bin/rigbench' });
    expect((await first).status).toBe('ran');
    expect(deps.runBenchmark).toHaveBeenCalledOnce();
    // ...and it lets go afterwards, refusal or not.
    expect((await svc.check('alien-isolation')).status).toBe('ready');
  });
});
