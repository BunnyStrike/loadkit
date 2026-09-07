import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_DELAY_MS, INTERVAL_MS, createTelemetrySchedule } from './schedule';
import type { Heartbeat } from './heartbeat';

const hb = { installId: 'id' } as Heartbeat;

describe('createTelemetrySchedule', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(enabled: () => boolean) {
    const sent: Heartbeat[] = [];
    const s = createTelemetrySchedule({ isEnabled: enabled, build: () => hb, send: async (h) => { sent.push(h); }, setTimeout, setInterval, clearTimeout, clearInterval });
    return { s, sent };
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
});
