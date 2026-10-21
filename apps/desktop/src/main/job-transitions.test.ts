import { describe, expect, it } from 'vitest';
import { benchmarkActivityDetail, createJobTransitionTracker } from './job-transitions';

describe('job transition tracker', () => {
  it('records a terminal state once across repeated ticks', () => {
    const note = createJobTransitionTracker([]);
    expect(note({ id: 'a', state: 'downloading' })).toBeUndefined();
    expect(note({ id: 'a', state: 'ready' })).toBe('install-finished');
    expect(note({ id: 'a', state: 'ready' })).toBeUndefined();
  });
  it('records a retry cycle twice', () => {
    const note = createJobTransitionTracker([]);
    expect(note({ id: 'a', state: 'failed' })).toBe('install-failed');
    expect(note({ id: 'a', state: 'queued' })).toBeUndefined();
    expect(note({ id: 'a', state: 'failed' })).toBe('install-failed');
  });
  it('ignores jobs already terminal at startup', () => {
    const note = createJobTransitionTracker([{ id: 'a', state: 'ready' }, { id: 'b', state: 'failed' }]);
    expect(note({ id: 'a', state: 'ready' })).toBeUndefined();
    expect(note({ id: 'b', state: 'failed' })).toBeUndefined();
  });
  it('records a job first seen this run whose first event is terminal', () => {
    const note = createJobTransitionTracker([{ id: 'a', state: 'ready' }]);
    expect(note({ id: 'new', state: 'ready' })).toBe('install-finished');
    expect(note({ id: 'r', state: 'recovery-needed' })).toBe('repair-needed');
  });
});

describe('benchmarkActivityDetail', () => {
  const ok = (fpsAvg: number) => ({ status: 'ok', result: { fpsAvg } } as never);
  it('gives verdict and fps, falling back to plain wording', () => {
    expect(benchmarkActivityDetail('success', ok(166.4))).toBe('Great · 166 fps');
    expect(benchmarkActivityDetail('success', ok(45))).toBe('Playable · 45 fps');
    expect(benchmarkActivityDetail('success', ok(20))).toBe('Rough · 20 fps');
    expect(benchmarkActivityDetail('success', null)).toBe('Benchmark finished');
    expect(benchmarkActivityDetail('failed', null)).toBe('Benchmark failed');
    expect(benchmarkActivityDetail('abandoned', null)).toBe('Benchmark did not finish');
  });
});
