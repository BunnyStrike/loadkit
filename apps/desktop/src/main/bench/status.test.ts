import { describe, it, expect } from 'vitest';
import { readStatusFile, deriveOutcome } from './status';
import type { StatusSnapshot } from './status';

const RAW_TERMINAL_SUCCESS = JSON.stringify({
  run_id: 'gamerun-2026-08-03T00-00-00',
  phase: 'done',
  terminal: true,
  ok: true,
  events: [
    { at: '2026-08-03T00:00:01Z', kind: 'launch', detail: 'alien-isolation' },
    { at: '2026-08-03T00:05:00Z', kind: 'pass_started', detail: 'rung 0 pass 1' },
    { at: '2026-08-03T00:10:00Z', kind: 'pass_imported', detail: 'import-deck-linux-alien-p1-abc123' },
    { at: '2026-08-03T00:10:00Z', kind: 'bundle_sealed', detail: 'a'.repeat(64) },
  ],
});

describe('readStatusFile', () => {
  it('returns null when the file cannot be read (absent/unwritable) — unknown, never a failure', () => {
    const deps = { readFile: () => { throw new Error('ENOENT'); } };
    expect(readStatusFile('/tmp/status.json', deps)).toBeNull();
  });

  it('returns null on unparseable JSON — a partial temp+rename read must never look terminal', () => {
    const deps = { readFile: () => '{"run_id": "x", "terminal": tr' };
    expect(readStatusFile('/tmp/status.json', deps)).toBeNull();
  });

  it('returns null when terminal/ok are missing or the wrong type, even if the JSON is valid', () => {
    const deps = { readFile: () => JSON.stringify({ run_id: 'x', phase: 'launch' }) };
    expect(readStatusFile('/tmp/status.json', deps)).toBeNull();
  });

  it('returns null for valid JSON that is not an object at all', () => {
    const deps = { readFile: () => JSON.stringify([1, 2, 3]) };
    expect(readStatusFile('/tmp/status.json', deps)).toBeNull();
  });

  it('parses a well-formed terminal:false snapshot', () => {
    const deps = { readFile: () => JSON.stringify({ run_id: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] }) };
    const snap = readStatusFile('/tmp/status.json', deps);
    expect(snap).toEqual({ runId: 'x', phase: 'capture_window', terminal: false, ok: false, error: undefined, events: [] });
  });

  it('parses a well-formed terminal success snapshot, including its events', () => {
    const deps = { readFile: () => RAW_TERMINAL_SUCCESS };
    const snap = readStatusFile('/tmp/status.json', deps);
    expect(snap?.terminal).toBe(true);
    expect(snap?.ok).toBe(true);
    expect(snap?.events).toHaveLength(4);
  });

  it('drops individual malformed event entries but keeps the rest and the snapshot itself', () => {
    const deps = {
      readFile: () => JSON.stringify({
        run_id: 'x',
        phase: 'failed',
        terminal: true,
        ok: false,
        error: 'boom',
        events: [null, 42, { at: '2026-08-03T00:00:00Z', kind: 'launch' }, { kind: 'no-at' }],
      }),
    };
    const snap = readStatusFile('/tmp/status.json', deps);
    expect(snap).not.toBeNull();
    expect(snap?.events).toEqual([{ at: '2026-08-03T00:00:00Z', kind: 'launch', detail: undefined }]);
  });
});

describe('deriveOutcome', () => {
  it('maps null (absent/unreadable/unparseable/malformed) to unknown', () => {
    expect(deriveOutcome(null)).toEqual({ kind: 'unknown' });
  });

  it('maps terminal:false to abandoned, regardless of ok', () => {
    const snap: StatusSnapshot = { runId: 'x', phase: 'capture_window', terminal: false, ok: false, events: [] };
    expect(deriveOutcome(snap)).toEqual({ kind: 'abandoned' });
  });

  it('maps terminal:true, ok:false to failed, surfacing the error and the events tail', () => {
    const snap: StatusSnapshot = {
      runId: 'x',
      phase: 'failed',
      terminal: true,
      ok: false,
      error: 'launcher never cleared',
      events: [{ at: 't', kind: 'launch' }, { at: 't2', kind: 'error', detail: 'launcher never cleared' }],
    };
    expect(deriveOutcome(snap)).toEqual({
      kind: 'failed',
      error: 'launcher never cleared',
      events: snap.events,
    });
  });

  it('falls back to a generic error message when ok:false but error is empty', () => {
    const snap: StatusSnapshot = { runId: 'x', phase: 'failed', terminal: true, ok: false, events: [] };
    const outcome = deriveOutcome(snap);
    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' && outcome.error.length > 0).toBe(true);
  });

  it('maps terminal:true, ok:true to success and surfaces the bundle hash', () => {
    const snap: StatusSnapshot = {
      runId: 'gamerun-1',
      phase: 'done',
      terminal: true,
      ok: true,
      events: [
        { at: 't1', kind: 'pass_imported', detail: 'import-deck-linux-alien-p1-abc123' },
        { at: 't2', kind: 'bundle_sealed', detail: 'a'.repeat(64) },
      ],
    };
    const outcome = deriveOutcome(snap);
    expect(outcome).toEqual({
      kind: 'success',
      runId: 'gamerun-1',
      bundles: [{ runId: 'import-deck-linux-alien-p1-abc123', bundleHash: 'a'.repeat(64) }],
      events: snap.events,
    });
  });

  it('surfaces every sealed bundle from a multi-pass ladder run, not just the last', () => {
    const snap: StatusSnapshot = {
      runId: 'gamerun-1',
      phase: 'done',
      terminal: true,
      ok: true,
      events: [
        { at: 't1', kind: 'pass_imported', detail: 'bundle-1' },
        { at: 't2', kind: 'bundle_sealed', detail: 'hash-1' },
        { at: 't3', kind: 'pass_imported', detail: 'bundle-2' },
        { at: 't4', kind: 'bundle_sealed', detail: 'hash-2' },
        { at: 't5', kind: 'pass_imported', detail: 'bundle-3' },
        { at: 't6', kind: 'bundle_sealed', detail: 'hash-3' },
      ],
    };
    const outcome = deriveOutcome(snap);
    expect(outcome.kind).toBe('success');
    expect(outcome.kind === 'success' && outcome.bundles).toEqual([
      { runId: 'bundle-1', bundleHash: 'hash-1' },
      { runId: 'bundle-2', bundleHash: 'hash-2' },
      { runId: 'bundle-3', bundleHash: 'hash-3' },
    ]);
  });

  it('a success with no matched pass_imported/bundle_sealed pair surfaces zero bundles, never a guessed hash', () => {
    const snap: StatusSnapshot = {
      runId: 'gamerun-1',
      phase: 'done',
      terminal: true,
      ok: true,
      events: [{ at: 't1', kind: 'pass_imported', detail: 'bundle-1' }], // no following bundle_sealed
    };
    const outcome = deriveOutcome(snap);
    expect(outcome).toEqual({ kind: 'success', runId: 'gamerun-1', bundles: [], events: snap.events });
  });
});
