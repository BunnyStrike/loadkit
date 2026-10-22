import { describe, it, expect } from 'vitest';
import { createLogger, updaterLogger } from './logger';
import { createRing } from './ring';
import type { DiagEvent } from './types';

function harness(over: Partial<Parameters<typeof createLogger>[0]> = {}) {
  const emitted: DiagEvent[] = [];
  const ring = createRing(10);
  const log = createLogger({
    ring,
    now: () => 1000,
    emit: (e) => { emitted.push(e); },
    ...over,
  });
  return { log, emitted, ring };
}

describe('createLogger', () => {
  it('emits a named event with its level and fields', () => {
    const { log, emitted } = harness();
    log.info('update.check.started', { version: '0.1.1' });
    expect(emitted[0]).toMatchObject({
      event: 'update.check.started',
      level: 'info',
      at: 1000,
      fields: { version: '0.1.1' },
    });
  });

  it('numbers events monotonically', () => {
    const { log, emitted } = harness();
    log.info('a');
    log.info('b');
    log.warn('c');
    expect(emitted.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  // The unknown-unknowns case: an error carries what was NOT instrumented.
  it('attaches the output tail to errors only', () => {
    const { log, emitted, ring } = harness();
    ring.push('something happened');
    log.info('fine');
    log.error('apply.failed');
    expect(emitted[0]?.tail).toBeUndefined();
    expect(emitted[1]?.tail).toEqual(['something happened', '[info] fine']);
  });

  it('records every event into the ring as well', () => {
    const { log, ring } = harness();
    log.info('update.check.started', { version: '0.1.1' });
    expect(ring.snapshot().join('\n')).toContain('update.check.started');
  });

  // The buffered record must be inert. The reporter holds it for up to 30s and serializes it
  // later, outside this module's guard - so if it held the caller's live object, a later
  // mutation (an error object gaining a circular reference to its own request) would poison a
  // batch that then throws in `send`, with no status, and gets retried forever.
  it('snapshots fields rather than buffering the caller\'s object', () => {
    const { log, emitted } = harness();
    const fields: Record<string, unknown> = { attempt: 1 };
    log.info('update.check.started', fields);
    fields.attempt = 2;
    (fields as { self?: unknown }).self = fields; // circular, as an in-flight request would be
    expect(emitted[0]?.fields).toEqual({ attempt: 1 });
    expect(() => JSON.stringify(emitted[0])).not.toThrow();
  });

  // The invariant that matters most. A logger that throws takes the app with it.
  it('never throws when the sink throws', () => {
    const { log } = harness({ emit: () => { throw new Error('sink exploded'); } });
    expect(() => log.error('apply.failed')).not.toThrow();
  });
});

describe('updaterLogger', () => {
  // electron-updater calls logger.info(message) with free text, not an event name.
  // Assigning our logger directly would turn its messages into event names.
  it('maps library text onto one event name, keeping the text as a field', () => {
    const { log, emitted } = harness();
    const adapter = updaterLogger(log);
    adapter.info('Checking for update');
    expect(emitted[0]).toMatchObject({
      event: 'update.lib',
      level: 'info',
      fields: { message: 'Checking for update' },
    });
  });

  it('maps error text to an error event, so it carries the tail', () => {
    const { log, emitted } = harness();
    updaterLogger(log).error('Cannot download update');
    expect(emitted[0]?.level).toBe('error');
    expect(emitted[0]?.event).toBe('update.lib');
  });

  it('tolerates the non-string values the library may pass', () => {
    const { log, emitted } = harness();
    const adapter = updaterLogger(log);
    expect(() => adapter.info(undefined)).not.toThrow();
    expect(() => adapter.warn({ nested: true })).not.toThrow();
    expect(emitted.length).toBe(2);
  });

  it('handles circular references without throwing', () => {
    const { log, emitted } = harness();
    const adapter = updaterLogger(log);
    // electron-updater error objects have circular references (e.g., request/socket)
    const circular: Record<string, unknown> = { name: 'HTTPError' };
    circular.self = circular;
    expect(() => adapter.error(circular)).not.toThrow();
    // Verify an event was still emitted despite serialization failure
    expect(emitted.length).toBe(1);
    expect(emitted[0]).toMatchObject({
      event: 'update.lib',
      level: 'error',
    });
  });
});

describe('createLogger sink', () => {
  it('mirrors each event (without the tail) to the sink', () => {
    const seen: Record<string, unknown>[] = [];
    const { log } = harness({ sink: (e) => { seen.push(e); } });
    log.info('a', { x: 1 });
    log.error('b');
    expect(seen).toEqual([
      { source: 'diagnostics', level: 'info', event: 'a', seq: 1, at: 1000, fields: { x: 1 } },
      { source: 'diagnostics', level: 'error', event: 'b', seq: 2, at: 1000 },
    ]);
  });

  it('a throwing sink neither throws nor stops the event reaching the reporter', () => {
    const { log, emitted } = harness({ sink: () => { throw new Error('disk full'); } });
    expect(() => log.warn('c')).not.toThrow();
    expect(emitted).toHaveLength(1);
  });
});
