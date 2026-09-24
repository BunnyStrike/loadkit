import { describe, expect, it, vi } from 'vitest';
import { restoreLeftoverLimiters, type LimiterRestoreDeps } from './limiter-restore';

const deps = (over: Partial<LimiterRestoreDeps> = {}): LimiterRestoreDeps => ({
  journalExists: () => true,
  cachedRunner: () => '/bench/rigbench-0.1.0_x',
  storePath: '/bench/index.sqlite',
  run: vi.fn(async () => ({ code: 0 })),
  log: vi.fn(),
  ...over,
});

describe('restoreLeftoverLimiters', () => {
  it('does nothing when there is no journal', async () => {
    const d = deps({ journalExists: () => false });
    expect(await restoreLeftoverLimiters(d)).toBe('none');
    expect(d.run).not.toHaveBeenCalled();
  });
  it('runs rigbench limiters restore against the bench store', async () => {
    const d = deps();
    expect(await restoreLeftoverLimiters(d)).toBe('restored');
    expect(d.run).toHaveBeenCalledWith('/bench/rigbench-0.1.0_x', ['limiters', 'restore', '--store', '/bench/index.sqlite']);
  });
  it('reports failure, and says so in the log, when rigbench exits non-zero', async () => {
    const d = deps({ run: vi.fn(async () => ({ code: 1 })) });
    expect(await restoreLeftoverLimiters(d)).toBe('failed');
    expect(d.log).toHaveBeenCalled();
  });
  it('never rejects, even when running rigbench throws', async () => {
    expect(await restoreLeftoverLimiters(deps({ run: vi.fn(async () => { throw new Error('ENOENT'); }) }))).toBe('failed');
  });
  it('says there is no runner to restore with', async () => {
    expect(await restoreLeftoverLimiters(deps({ cachedRunner: () => null }))).toBe('no-runner');
  });
});
