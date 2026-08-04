import { describe, it, expect, vi } from 'vitest';
import { createBenchmarkService, type BenchmarkServiceDeps, type PlatformSnapshot } from './service';
import type { BenchmarkOutcome, BenchmarkTarget } from '../../shared/bench-types';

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

type StoredResult = { outcome: BenchmarkOutcome; unverified: boolean } | null;

/** An in-memory stand-in for main/index.ts's writeLastResultFile/readLastResultFile, going
 *  through REAL JSON serialization on every write/read — not a bare in-memory reference — so a
 *  test built on this store proves the same thing the real disk-backed version has to: that a
 *  result written by one call and read back by a LATER, independent call (the fix round 1
 *  scenario — a successful run's own IPC response is delivered to nobody, because destroyWindow()
 *  tore down the exact renderer that asked for it) survives the trip unchanged. */
function makeLastResultStore() {
  let json: string | null = null;
  return {
    readLastResult: (): StoredResult => (json === null ? null : (JSON.parse(json) as StoredResult)),
    writeLastResult: (r: StoredResult) => { json = r === null ? null : JSON.stringify(r); },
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
    it('delegates straight to the injected reattach when it has something to say', async () => {
      const reattach = vi.fn(async () => ({ status: 'resolved' as const, outcome: { kind: 'unknown' as const } }));
      const svc = createBenchmarkService(baseDeps({ reattach }));
      expect(await svc.reattach()).toEqual({ status: 'resolved', outcome: { kind: 'unknown' } });
      expect(reattach).toHaveBeenCalledOnce();
    });

    it('an in-progress run from the injected reattach wins outright, even with a persisted result sitting there', async () => {
      const readLastResult = vi.fn(() => ({ outcome: { kind: 'success' as const, runId: 'r1', bundles: [], events: [] }, unverified: false }));
      const svc = createBenchmarkService(baseDeps({
        reattach: async () => ({ status: 'in-progress' }),
        readLastResult,
      }));
      expect(await svc.reattach()).toEqual({ status: 'in-progress' });
      // Must not even consult (let alone consume/clear) a persisted result while a run is still
      // genuinely live — 'in-progress' must never be masked by stale leftover data.
      expect(readLastResult).not.toHaveBeenCalled();
    });

    it('falls through to a persisted result ONLY when the injected reattach says none, and consumes it', async () => {
      const outcome: BenchmarkOutcome = { kind: 'success', runId: 'r1', bundles: [{ runId: 'r1-p1', bundleHash: 'h1' }], events: [] };
      const writeLastResult = vi.fn();
      const svc = createBenchmarkService(baseDeps({
        reattach: async () => ({ status: 'none' }),
        readLastResult: () => ({ outcome, unverified: true }),
        writeLastResult,
      }));
      expect(await svc.reattach()).toEqual({ status: 'resolved', outcome, unverified: true });
      // Consumed — cleared so a later mount doesn't see the same result forever.
      expect(writeLastResult).toHaveBeenCalledWith(null);
    });

    it('reports plain "none" when neither an in-progress/crash-recovered run nor a persisted result exists', async () => {
      const svc = createBenchmarkService(baseDeps({ reattach: async () => ({ status: 'none' }), readLastResult: () => null }));
      expect(await svc.reattach()).toEqual({ status: 'none' });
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

    it('passes the resolved binary path and materialized recipe to runBenchmark', async () => {
      const runBenchmark = vi.fn(async () => ({ kind: 'unknown' as const }));
      const materialized = { recipesDir: '/tmp/recipes/x', routesDir: '/tmp/routes/x' };
      const svc = createBenchmarkService(baseDeps({
        ensureRunner: async () => ({ ok: true, path: '/opt/rigbench' }),
        materializeRecipe: () => materialized,
        runBenchmark,
      }));
      await svc.start('alien-isolation');
      expect(runBenchmark).toHaveBeenCalledWith(TARGET, '/opt/rigbench', materialized);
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

  describe('result persistence — surviving the renderer being destroyed mid-run (fix round 1, Critical)', () => {
    // THE scenario the whole fix is about: runBenchmark's own return value goes to a webContents
    // that destroyWindow() (inside it) already tore down — start()'s own `{status:'ran', ...}`
    // return is never actually delivered anywhere. Modeled here by simply IGNORING start()'s
    // return value entirely and asking a completely separate reattach() call whether it can still
    // find the result — exactly what a freshly mounted (post-recreate) renderer does.
    it('THE END-TO-END PROOF: start() persists the outcome+unverified, and a LATER, INDEPENDENT reattach() call recovers it — even when start()\'s own return value is never looked at', async () => {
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

      // A brand-new renderer mounts and asks reattach(), same as Benchmark.tsx does on mount.
      const recovered = await svc.reattach();
      expect(recovered).toEqual({ status: 'resolved', outcome, unverified: true });
      // The exact three things the review called out as silently discarded: bundle hash, pass
      // count (bundles.length), and unverified.
      expect((recovered as { outcome: { bundles: { bundleHash: string }[] } }).outcome.bundles[0].bundleHash).toBe('a'.repeat(64));
      expect((recovered as { unverified: boolean }).unverified).toBe(true);

      // Consumed — a THIRD mount must not see the same result yet again.
      expect(await svc.reattach()).toEqual({ status: 'none' });
    });

    it('persists windowRestoreFailed too, so a headless-but-resolved run is never silently swallowed', async () => {
      const outcome: BenchmarkOutcome = { kind: 'unknown', windowRestoreFailed: true };
      const svc = createBenchmarkService(baseDeps({ runBenchmark: async () => outcome }));
      await svc.start('alien-isolation');
      expect(await svc.reattach()).toEqual({ status: 'resolved', outcome, unverified: false });
    });

    it('writeLastResult is called with the outcome and preflight\'s own unverified flag, unconditionally, before start() returns', async () => {
      const writeLastResult = vi.fn();
      const outcome: BenchmarkOutcome = { kind: 'failed', error: 'crashed', events: [] };
      const svc = createBenchmarkService(baseDeps({ runBenchmark: async () => outcome, writeLastResult }));
      await svc.start('alien-isolation');
      expect(writeLastResult).toHaveBeenCalledWith({ outcome, unverified: false });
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
  });
});
