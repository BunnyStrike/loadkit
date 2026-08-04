import { describe, it, expect, vi } from 'vitest';
import { createBenchmarkService, type BenchmarkServiceDeps, type PlatformSnapshot } from './service';
import type { BenchmarkTarget } from '../../shared/bench-types';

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

function baseDeps(overrides: Partial<BenchmarkServiceDeps> = {}): BenchmarkServiceDeps {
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
    it('delegates straight to the injected reattach', async () => {
      const reattach = vi.fn(async () => ({ status: 'resolved' as const, outcome: { kind: 'unknown' as const } }));
      const svc = createBenchmarkService(baseDeps({ reattach }));
      expect(await svc.reattach()).toEqual({ status: 'resolved', outcome: { kind: 'unknown' } });
      expect(reattach).toHaveBeenCalledOnce();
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
});
