import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_DELAY_MS, INTERVAL_MS, MIN_GAP_MS, createTelemetrySchedule } from './schedule';
import type { Heartbeat } from './heartbeat';
import type { SendOutcome } from './reporter';

const hb = { installId: 'id' } as Heartbeat;

describe('createTelemetrySchedule', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(enabled: () => boolean, opts: { lastSent?: number | null; outcome?: SendOutcome } = {}) {
    const sent: Heartbeat[] = [];
    let lastSent = opts.lastSent ?? null;
    const written: number[] = [];
    const s = createTelemetrySchedule({
      isEnabled: enabled,
      build: () => hb,
      send: async (h) => { sent.push(h); return opts.outcome ?? 'sent'; },
      setTimeout, setInterval, clearTimeout, clearInterval,
      readLastSent: () => lastSent,
      writeLastSent: (at) => { lastSent = at; written.push(at); },
      now: () => Date.now(),
    });
    return { s, sent, written, getLastSent: () => lastSent };
  }

  it('sends 10 s after start, then every 24 h, only while enabled', async () => {
    let on = true;
    const { s, sent } = make(() => on);
    s.start();
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS - 1);
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(sent).toHaveLength(2);
    on = false;
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(sent).toHaveLength(2);
  });
  it('sendNow sends immediately when enabled and not when disabled; stop cancels everything', async () => {
    let on = false;
    const { s, sent } = make(() => on);
    s.start();
    s.sendNow();
    expect(sent).toHaveLength(0);
    on = true;
    s.sendNow();
    expect(sent).toHaveLength(1);
    s.stop();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 2);
    expect(sent).toHaveLength(1);
  });
  it('stamps the last-sent time only after a send that resolves "sent"', async () => {
    const { s, sent, written } = make(() => true, { outcome: 'dropped' });
    s.start();
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS);
    expect(sent).toHaveLength(1);
    expect(written).toEqual([]);
  });
  it('a launch 1 h after the last send does not send; 21 h after does', async () => {
    const now = Date.now();
    const { s: soon, sent: sentSoon } = make(() => true, { lastSent: now - 1 * 3_600_000 });
    soon.start();
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS);
    expect(sentSoon).toHaveLength(0);

    const { s: later, sent: sentLater } = make(() => true, { lastSent: now - 21 * 3_600_000 });
    later.start();
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS);
    expect(sentLater).toHaveLength(1);
  });
  it('sendNow ignores the gap', async () => {
    const { s, sent } = make(() => true, { lastSent: Date.now() - 1 * 3_600_000 });
    s.sendNow();
    expect(sent).toHaveLength(1);
  });
  it('MIN_GAP_MS is 20 hours', () => {
    expect(MIN_GAP_MS).toBe(20 * 3_600_000);
  });
});

describe('createTelemetrySchedule flush hook', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  function make(o: { enabled: boolean; outcome?: SendOutcome; lastSent?: number | null; flush: () => Promise<unknown> }) {
    return createTelemetrySchedule({
      isEnabled: () => o.enabled, build: () => ({}) as Heartbeat, send: async () => o.outcome ?? 'sent',
      setTimeout, setInterval, clearTimeout, clearInterval, readLastSent: () => o.lastSent ?? null, writeLastSent: () => {}, now: () => Date.now(), flush: o.flush,
    });
  }
  it('flushes on each tick while disabled (to clear the queue) and swallows flush errors', async () => {
    const flush = vi.fn(async () => { throw new Error('boom'); });
    const s = make({ enabled: false, flush });
    s.start();
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS);
    expect(flush).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(flush).toHaveBeenCalledTimes(2);
  });
  it('while enabled, flushes only after a report was sent', async () => {
    const sent = vi.fn(async () => 0);
    const s = make({ enabled: true, flush: sent }); s.start();
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS);
    expect(sent).toHaveBeenCalled();
    const dropped = vi.fn(async () => 0);
    make({ enabled: true, outcome: 'dropped', flush: dropped }).start();
    const gap = vi.fn(async () => 0);
    make({ enabled: true, lastSent: Date.now(), flush: gap }).start();
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS);
    expect(dropped).not.toHaveBeenCalled();
    expect(gap).not.toHaveBeenCalled();
  });
});
