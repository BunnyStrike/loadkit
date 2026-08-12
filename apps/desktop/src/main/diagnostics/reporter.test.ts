import { describe, it, expect, vi } from 'vitest';
import { createReporter } from './reporter';
import type { DiagBatch, DiagEvent } from './types';

const anEvent = (over: Partial<DiagEvent> = {}): DiagEvent => ({
  event: 'test.event', level: 'info', seq: 1, at: 1000, ...over,
});

function harness(over: Partial<Parameters<typeof createReporter>[0]> = {}) {
  const sent: DiagBatch[] = [];
  const reporter = createReporter({
    token: 'a-token',
    deviceId: 'device-1',
    sessionId: 'session-1',
    appVersion: '0.1.2',
    platform: 'linux',
    maxBuffered: 100,
    send: async (batch) => { sent.push(batch); },
    ...over,
  });
  return { reporter, sent };
}

describe('createReporter', () => {
  it('batches rather than sending per event', async () => {
    const { reporter, sent } = harness();
    reporter.record(anEvent({ seq: 1 }));
    reporter.record(anEvent({ seq: 2 }));
    expect(sent).toEqual([]);
    await reporter.flush();
    expect(sent.length).toBe(1);
    expect(sent[0]?.events.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('stamps the batch with device identity', async () => {
    const { reporter, sent } = harness();
    reporter.record(anEvent());
    await reporter.flush();
    expect(sent[0]).toMatchObject({
      deviceId: 'device-1', sessionId: 'session-1', appVersion: '0.1.2', platform: 'linux',
    });
  });

  it('sends nothing when there is nothing to send', async () => {
    const { reporter, sent } = harness();
    await reporter.flush();
    expect(sent).toEqual([]);
  });

  // The structural guarantee: no token, no request is ever constructed.
  it('is completely inert without a token', async () => {
    const send = vi.fn();
    const { reporter } = harness({ token: undefined, send });
    reporter.record(anEvent());
    reporter.record(anEvent());
    await reporter.flush();
    expect(send).not.toHaveBeenCalled();
    expect(reporter.pending()).toBe(0);
  });

  // An offline device buffers, drops, and carries on. It does not accumulate until
  // something bursts.
  it('drops oldest events past the buffer cap', async () => {
    const { reporter, sent } = harness({ maxBuffered: 3 });
    for (let i = 1; i <= 6; i += 1) reporter.record(anEvent({ seq: i }));
    expect(reporter.pending()).toBe(3);
    await reporter.flush();
    expect(sent[0]?.events.map((e) => e.seq)).toEqual([4, 5, 6]);
  });

  it('never throws when the transport rejects', async () => {
    const { reporter } = harness({ send: async () => { throw new Error('offline'); } });
    reporter.record(anEvent());
    await expect(reporter.flush()).resolves.toBeUndefined();
  });

  it('keeps events for the next flush when the transport rejects', async () => {
    const { reporter } = harness({ send: async () => { throw new Error('offline'); } });
    reporter.record(anEvent());
    await reporter.flush();
    expect(reporter.pending()).toBe(1);
  });

  // A rejected batch retried forever is a loop that never drains.
  it('drops a batch the server refused as malformed', async () => {
    const { reporter } = harness({
      send: async () => { throw Object.assign(new Error('bad request'), { status: 400 }); },
    });
    reporter.record(anEvent());
    await reporter.flush();
    expect(reporter.pending()).toBe(0);
  });

  it('clears the buffer on a successful flush', async () => {
    const { reporter } = harness();
    reporter.record(anEvent());
    await reporter.flush();
    expect(reporter.pending()).toBe(0);
  });
});
