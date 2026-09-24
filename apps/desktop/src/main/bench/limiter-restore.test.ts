import { EventEmitter } from 'node:events';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { BenchmarkOutcome } from '../../shared/bench-types';
import {
  restoreAfterRun, restoreLeftoverLimiters, runWithTimeout, withLimiterRestore,
  type ChildLike, type LimiterRestoreDeps,
} from './limiter-restore';

/** A fake child: an EventEmitter (so `.on('exit'|'error', cb)` behaves like a real ChildProcess,
 *  and tests can `emit(...)` to drive it) plus a `kill` spy, matching the minimal ChildLike surface
 *  runWithTimeout needs. */
type FakeChild = EventEmitter & ChildLike & { kill: ReturnType<typeof vi.fn> };
function fakeChild(): FakeChild {
  const emitter = new EventEmitter();
  return Object.assign(emitter, { kill: vi.fn() }) as FakeChild;
}

const deps = (over: Partial<LimiterRestoreDeps> = {}): LimiterRestoreDeps => ({
  journalPath: '/bench/limiters-journal.json',
  journalExists: () => true,
  runInProgress: async () => false,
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
  // rigbench is detached and outlives a LoadKit crash: a relaunched LoadKit must not pull dxvk.conf
  // out from under a live measured run (its later passes would seal as vsync off while capped).
  it('leaves the journal alone while a benchmark is still running', async () => {
    const d = deps({ runInProgress: async () => true });
    expect(await restoreLeftoverLimiters(d)).toBe('run-in-progress');
    expect(d.run).not.toHaveBeenCalled();
  });
  it('treats an in-progress check that throws as a live run (never restores under one)', async () => {
    const d = deps({ runInProgress: async () => { throw new Error('boom'); } });
    expect(await restoreLeftoverLimiters(d)).toBe('run-in-progress');
    expect(d.run).not.toHaveBeenCalled();
  });
  it('logs "timed out" (not "exited null") when the run deps report a timeout', async () => {
    const d = deps({ run: vi.fn(async () => ({ code: null, timedOut: true })) });
    expect(await restoreLeftoverLimiters(d)).toBe('failed');
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('timed out'));
  });
});

describe('runWithTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves with the exit code when the child exits before the timeout, and does not kill it', async () => {
    const child = fakeChild();
    const promise = runWithTimeout(() => child, 30_000);
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual({ code: 0, timedOut: false });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('kills the child with SIGKILL and resolves timed out when it never exits', async () => {
    const child = fakeChild();
    const promise = runWithTimeout(() => child, 30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(promise).resolves.toEqual({ code: null, timedOut: true });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('resolves { code: null, timedOut: false } on an error event, and does not kill the child', async () => {
    const child = fakeChild();
    const promise = runWithTimeout(() => child, 30_000);
    child.emit('error', new Error('ENOENT'));
    await expect(promise).resolves.toEqual({ code: null, timedOut: false });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('never resolves twice: an exit that arrives after the timeout fired is ignored', async () => {
    const child = fakeChild();
    const promise = runWithTimeout(() => child, 30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual({ code: null, timedOut: true });
  });
});

const success: BenchmarkOutcome = { kind: 'success', runId: 'r', bundles: [], events: [{ at: 't0', kind: 'limiter_lifted', detail: 'dxvk: syncInterval' }] };
const failed: BenchmarkOutcome = { kind: 'failed', error: 'boom', events: [] };
const NOW = '2026-09-23T12:00:00.000Z';

describe('withLimiterRestore', () => {
  it('records that LoadKit put the limits back after rigbench stopped early', () => {
    const out = withLimiterRestore(success, 'restored', '/bench/limiters-journal.json', NOW);
    expect(out.kind === 'success' && out.events.at(-1)).toEqual({
      at: NOW, kind: 'limiter_restored', detail: 'LoadKit put the frame limits back after rigbench stopped early',
    });
  });
  it('records a failed restore naming the journal', () => {
    const out = withLimiterRestore(failed, 'failed', '/bench/limiters-journal.json', NOW);
    const last = out.kind === 'failed' ? out.events.at(-1) : undefined;
    expect(last?.kind).toBe('limiter_restore_failed');
    expect(last?.at).toBe(NOW);
    expect(last?.detail).toContain('/bench/limiters-journal.json');
  });
  it('adds nothing when there was nothing to restore', () => {
    expect(withLimiterRestore(success, 'none', '/j', NOW)).toEqual(success);
    expect(withLimiterRestore(success, 'no-runner', '/j', NOW)).toEqual(success);
  });
  it('leaves outcomes without an event list untouched', () => {
    expect(withLimiterRestore({ kind: 'abandoned' }, 'restored', '/j', NOW)).toEqual({ kind: 'abandoned' });
    expect(withLimiterRestore({ kind: 'unknown', warmup: 'warm' }, 'failed', '/j', NOW)).toEqual({ kind: 'unknown', warmup: 'warm' });
  });
  it('does not mutate the outcome it was given', () => {
    const before = JSON.stringify(success);
    withLimiterRestore(success, 'restored', '/j', NOW);
    expect(JSON.stringify(success)).toBe(before);
  });
});

describe('restoreAfterRun', () => {
  it('restores a leftover journal once rigbench has exited and records it on the outcome', async () => {
    const d = deps();
    const out = await restoreAfterRun(d, success, () => NOW);
    expect(d.run).toHaveBeenCalledWith('/bench/rigbench-0.1.0_x', ['limiters', 'restore', '--store', '/bench/index.sqlite']);
    expect(out.kind === 'success' && out.events.at(-1)?.kind).toBe('limiter_restored');
  });
  it('is a no-op after a clean run (rigbench already cleared its journal)', async () => {
    const d = deps({ journalExists: () => false });
    expect(await restoreAfterRun(d, success, () => NOW)).toEqual(success);
    expect(d.run).not.toHaveBeenCalled();
  });
});
