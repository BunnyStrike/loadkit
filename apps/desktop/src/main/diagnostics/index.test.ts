import { describe, it, expect, vi, afterEach } from 'vitest';
import { initDiagnostics, encodeBatch } from './index';
import type { DiagBatch } from './types';

/** A fetch stub. Nothing here ever touches the network - the endpoint is a local sentinel. */
function stubFetch() {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (url: unknown) => {
    calls.push(String(url));
    return { ok: true, status: 200 } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

function start(over: Partial<Parameters<typeof initDiagnostics>[0]> = {}) {
  return initDiagnostics({
    token: 'a-token',
    endpoint: 'http://diagnostics.invalid/ingest',
    appVersion: '0.1.2',
    platform: 'linux',
    readDeviceId: () => 'device-1',
    writeDeviceId: () => {},
    // No timer in tests: every flush under test is one this code decided to make.
    onFlushTimer: () => {},
    ...over,
  });
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('initDiagnostics', () => {
  // Spec §3.4: "on a timer, immediately on an error event, and on quit." The error case is the
  // one that matters - the device may be about to hang or be force-quit, and the error event is
  // the only one carrying `tail`.
  it('flushes immediately on an error event', async () => {
    const { calls } = stubFetch();
    const diag = start();
    diag.log.error('apply.failed', { reason: 'exit 1' });
    await Promise.resolve();
    expect(calls).toEqual(['http://diagnostics.invalid/ingest']);
  });

  it('does not flush on a non-error event', async () => {
    const { calls } = stubFetch();
    const diag = start();
    diag.log.info('update.check.started');
    diag.log.warn('update.slow');
    diag.log.debug('noise');
    await Promise.resolve();
    expect(calls).toEqual([]);
  });

  // Without a token nothing is ever sent, error or not. The structural guarantee outranks the
  // flush rule.
  it('still constructs no request on an error when there is no token', async () => {
    const { calls } = stubFetch();
    const diag = start({ token: undefined });
    diag.log.error('apply.failed');
    await Promise.resolve();
    expect(calls).toEqual([]);
  });
});

describe('encodeBatch', () => {
  it('serializes a normal batch', () => {
    const batch: DiagBatch = {
      deviceId: 'd', sessionId: 's', appVersion: '0.1.2', platform: 'linux',
      events: [{ event: 'e', level: 'info', seq: 1, at: 1000 }],
    };
    expect(JSON.parse(encodeBatch(batch))).toEqual(batch);
  });

  // A plain throw has no `.status`, which the reporter reads as transient - so it would re-queue
  // this batch and retry it forever, blocking every later event behind it. Tagging it 400 makes
  // it a drop.
  it('reports an unserializable batch as a 4xx so it is dropped, not retried', () => {
    const batch = {
      deviceId: 'd', sessionId: 's', appVersion: '0.1.2', platform: 'linux',
      events: [{ event: 'e', level: 'info', seq: 1, at: 1000, fields: {} as Record<string, unknown> }],
    } satisfies DiagBatch;
    const fields = batch.events[0]!.fields!;
    fields.self = fields;

    let thrown: unknown;
    try { encodeBatch(batch); } catch (err) { thrown = err; }
    expect((thrown as { status?: number } | undefined)?.status).toBe(400);
  });
});
