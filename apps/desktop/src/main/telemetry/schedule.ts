import type { Heartbeat } from './heartbeat';

export const INITIAL_DELAY_MS = 10_000;
export const INTERVAL_MS = 86_400_000;

export interface ScheduleDeps {
  isEnabled(): boolean;
  build(): Heartbeat;
  send(hb: Heartbeat): Promise<unknown>;
  setTimeout: typeof setTimeout;
  setInterval: typeof setInterval;
  clearTimeout: typeof clearTimeout;
  clearInterval: typeof clearInterval;
}

/** The consent check happens at every tick, not at start: turning the report off in Settings
 *  stops the next send without a restart, and turning it on sends within the initial delay. */
export function createTelemetrySchedule(d: ScheduleDeps): { start(): void; stop(): void; sendNow(): void } {
  let initial: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    if (!d.isEnabled()) return;
    void d.send(d.build());
  };
  return {
    start() {
      if (initial || interval) return;
      initial = d.setTimeout(tick, INITIAL_DELAY_MS);
      interval = d.setInterval(tick, INTERVAL_MS);
    },
    stop() {
      if (initial) d.clearTimeout(initial);
      if (interval) d.clearInterval(interval);
      initial = null;
      interval = null;
    },
    sendNow: tick,
  };
}
