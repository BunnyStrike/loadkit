import { describe, expect, it } from 'vitest';
import type { BenchmarkOutcome, StatusEvent } from '@shared/bench-types';
import { asSentence, revealHeadline, shortHash, timelineFrom } from './pressPlay';

const ev = (kind: string, detail?: string, at = '2026-09-22T21:09:00Z'): StatusEvent => ({ at, kind, detail });

describe('asSentence', () => {
  it('capitalises a preflight fragment and ends it', () => {
    expect(asSentence('switch to Game Mode to run this benchmark')).toBe('Switch to Game Mode to run this benchmark.');
    expect(asSentence('Already a sentence.')).toBe('Already a sentence.');
    expect(asSentence('')).toBe('');
  });
});

describe('timelineFrom', () => {
  it('reads a pass as measured only when rigbench sealed its bundle', () => {
    const outcome: BenchmarkOutcome = {
      kind: 'success', runId: 'r', bundles: [],
      events: [
        ev('started'), ev('pass_started', 'pass 1'), ev('launch', 'elden-ring'), ev('capture_window'),
        ev('pass_imported', 'p1'), ev('bundle_sealed', 'a3f9e1b2c4d5e6f70011'),
        ev('pass_started', 'pass 2'), ev('launch', 'elden-ring'),
      ],
    };
    const rows = timelineFrom(outcome);
    expect(rows.map((r) => r.label)).toEqual(['LoadKit closed', 'Pass 1 measured', 'Pass 2 not kept', 'LoadKit reopened']);
    expect(rows[1]).toMatchObject({ tone: 'ok', detail: 'Captured and sealed · a3f9e1b2…' });
    // The window closed before the warm-up; the first event is the measured run's, not that moment.
    expect(rows[0].at).toBeNull();
    expect(rows[2].tone).toBe('bad');
  });

  it('puts a failed run’s error on the pass it stopped in', () => {
    const outcome: BenchmarkOutcome = {
      kind: 'failed', error: 'route checkpoint not reached',
      events: [ev('pass_started', 'pass 1'), ev('pass_imported', 'p1'), ev('bundle_sealed', 'h1'), ev('pass_started', 'pass 2')],
    };
    const rows = timelineFrom(outcome);
    expect(rows[2]).toMatchObject({ label: 'Pass 2 stopped', detail: 'route checkpoint not reached', tone: 'bad' });
  });

  it('says a run failed before any pass began', () => {
    const rows = timelineFrom({ kind: 'failed', error: 'launch failed', events: [ev('started')] });
    expect(rows.map((r) => r.label)).toEqual(['LoadKit closed', 'Stopped before a pass began', 'LoadKit reopened']);
  });

  it('reports a game that would not close', () => {
    const rows = timelineFrom({ kind: 'success', runId: 'r', bundles: [], events: [ev('pass_started', 'pass 1'), ev('stop_failed', 'timeout')] });
    expect(rows.some((r) => r.label === 'The game didn’t close cleanly' && r.detail === 'timeout')).toBe(true);
  });

  it('says what the outcome recorded about the warm-up, and nothing when it isn’t known', () => {
    const base = { kind: 'success' as const, runId: 'r', bundles: [], events: [] };
    expect(timelineFrom({ ...base, warmup: 'warm' })[1]).toMatchObject({ label: 'Warm-up', tone: 'ok' });
    expect(timelineFrom({ ...base, warmup: 'cold' })[1]).toMatchObject({ label: 'Warm-up not counted', tone: 'bad' });
    expect(timelineFrom(base).some((r) => r.label.startsWith('Warm-up'))).toBe(false);
  });

  it('claims no passes for a run with no record', () => {
    expect(timelineFrom({ kind: 'unknown' }).map((r) => r.label)).toEqual(['LoadKit closed', 'LoadKit reopened']);
    expect(timelineFrom({ kind: 'unknown' })[0].at).toBeNull();
  });

  it('shows limiters lifted and put back, and a failed restore in red', () => {
    const rows = timelineFrom({ kind: 'success', runId: 'r', bundles: [], events: [
      ev('limiter_lifted', 'game: Vertical Sync'), ev('limiter_lifted', 'dxvk: syncInterval'),
      ev('pass_started', 'pass 1'), ev('bundle_sealed', 'h1'),
      ev('limiter_restored', '/g/dxvk.conf'),
    ] });
    expect(rows.map((r) => r.label)).toContain('Frame limits lifted');
    expect(rows.find((r) => r.label === 'Frame limits lifted')?.detail).toBe('Game vsync, Proton vsync');
    expect(rows.map((r) => r.label)).toContain('Frame limits put back');
    const failed = timelineFrom({ kind: 'success', runId: 'r', bundles: [], events: [ev('limiter_restore_failed', '/g/dxvk.conf: EACCES')] });
    expect(failed.find((r) => r.label === 'A frame limit couldn’t be put back')).toMatchObject({ tone: 'bad' });
  });

  // A skipped restore is deliberate (rigbench leaves a file that changed during the run alone and
  // clears its journal), so nothing retries — unlike a failed restore, the copy must not say so.
  it('tells the player to check a frame-limit file that changed during the run, not to expect a retry', () => {
    const rows = timelineFrom({ kind: 'success', runId: 'r', bundles: [], events: [
      ev('limiter_lifted', 'dxvk: syncInterval'),
      ev('limiter_restore_skipped', '/g/dxvk.conf changed since the run; left as is'),
    ] });
    const row = rows.find((r) => r.label === 'A frame-limit file changed during the run');
    expect(row).toMatchObject({ tone: 'bad' });
    expect(row?.detail).toContain('/g/dxvk.conf');
    expect(row?.detail).toContain('check that file');
    expect(row?.detail).not.toContain('retries');
    expect(rows.map((r) => r.label)).not.toContain('Frame limits put back');
  });
});

describe('revealHeadline / shortHash', () => {
  it('only a success reads as complete', () => {
    expect(revealHeadline({ kind: 'success', runId: 'r', bundles: [], events: [] }).ok).toBe(true);
    expect(revealHeadline({ kind: 'abandoned' }).eyebrow).toBe('Benchmark didn’t finish');
    expect(revealHeadline({ kind: 'unknown' }).ok).toBe(false);
  });

  it('shortens long hashes only', () => {
    expect(shortHash('abcdef')).toBe('abcdef');
    expect(shortHash('0123456789abcdef')).toBe('01234567…');
  });
});
