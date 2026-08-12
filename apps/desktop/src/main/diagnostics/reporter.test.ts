import { describe, it, expect, vi } from 'vitest';
import { createReporter } from './reporter';
import type { DiagBatch, DiagEvent } from './types';

const anEvent = (over: Partial<DiagEvent> = {}): DiagEvent => ({
  event: 'test.event', level: 'info', seq: 1, at: 1000, ...over,
});

function harness(over: Partial<Parameters<typeof createReporter>[0]> = {}) {
  const sent: DiagBatch[] = [];
  const warnings: string[] = [];
  const reporter = createReporter({
    warn: (m) => { warnings.push(m); },
    token: 'a-token',
    deviceId: 'device-1',
    sessionId: 'session-1',
    appVersion: '0.1.2',
    platform: 'linux',
    maxBuffered: 100,
    send: async (batch) => { sent.push(batch); },
    ...over,
  });
  return { reporter, sent, warnings };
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

  // A silent drop is indistinguishable from a healthy quiet device. 401 - the device's token
  // not matching the box's - is a 4xx, so without this the ONLY symptom of a wrong token is an
  // empty read, which reads as "nothing happened."
  it('warns, naming the status, when a batch is dropped', async () => {
    const { reporter, warnings } = harness({
      send: async () => { throw Object.assign(new Error('unauthorized'), { status: 401 }); },
    });
    reporter.record(anEvent());
    await reporter.flush();
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('401');
  });

  it('does not warn when a batch is merely deferred', async () => {
    const { reporter, warnings } = harness({ send: async () => { throw new Error('offline'); } });
    reporter.record(anEvent());
    await reporter.flush();
    expect(warnings).toEqual([]);
  });

  // The 4xx/5xx split is the single decision separating data-loss from retry, and it is exactly
  // the kind of branch a later "simplification" flattens into `if (status) return`. Pin both
  // sides of the boundary: 499 is still a refusal, 500 is still transient.
  it('drops a 499 but retries a 500', async () => {
    const dropped = harness({
      send: async () => { throw Object.assign(new Error('client'), { status: 499 }); },
    });
    dropped.reporter.record(anEvent());
    await dropped.reporter.flush();
    expect(dropped.reporter.pending()).toBe(0);

    const retried = harness({
      send: async () => { throw Object.assign(new Error('server'), { status: 500 }); },
    });
    retried.reporter.record(anEvent());
    await retried.reporter.flush();
    expect(retried.reporter.pending()).toBe(1);
    expect(retried.warnings).toEqual([]);
  });

  it('clears the buffer on a successful flush', async () => {
    const { reporter } = harness();
    reporter.record(anEvent());
    await reporter.flush();
    expect(reporter.pending()).toBe(0);
  });
});
