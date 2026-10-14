import { join } from 'node:path';
import type { Heartbeat } from './heartbeat';
import type { SendOutcome } from './reporter';

/** Under `loadkit/`, beside telemetry-id. Holds the epoch ms of the last successful send, as
 *  plain text - the persisted half of "once a day": the interval timer alone restarts on every
 *  launch, so a relaunch inside MIN_GAP_MS needs this to know a send already happened. */
export function lastSentPath(userData: string): string {
  return join(userData, 'loadkit', 'telemetry-sent');
}

export const INITIAL_DELAY_MS = 10_000;
export const INTERVAL_MS = 86_400_000;
/** A relaunch inside this window of the last successful send must not send again, even though
 *  the initial-delay timer fires again on every launch. */
export const MIN_GAP_MS = 20 * 3_600_000;

export interface ScheduleDeps {
  isEnabled(): boolean;
  build(): Heartbeat;
  send(hb: Heartbeat): Promise<SendOutcome>;
  setTimeout: typeof setTimeout;
  setInterval: typeof setInterval;
  clearTimeout: typeof clearTimeout;
  clearInterval: typeof clearInterval;
  /** Epoch ms of the last successful send, or null if there has never been one. */
  readLastSent(): number | null;
  writeLastSent(at: number): void;
  now(): number;
  /** Outcome queue flush. While reporting is off it runs on every tick (flushOutcomes then wipes the
   *  queue). While on, it runs ONLY right after a daily report was actually sent ('sent'), so fix
   *  results go out "with the next report": a relaunch inside the gap, or a dropped report, leaves
   *  them queued. Never throws into the timer. */
  flush?(): Promise<unknown>;
}

/** The consent check happens at every tick, not at start: turning the report off in Settings
 *  stops the next send without a restart, and turning it on sends within the initial delay.
 *
 *  The tick also enforces "once a day" against wall-clock time, not just the interval timer: a
 *  relaunch inside MIN_GAP_MS of the last successful send is skipped, or every restart within a
 *  day would otherwise resend (the initial-delay timer starts fresh on every launch). `sendNow`
 *  (Settings' "Keep on" / toggle-on) ignores the gap — a person acting in Settings expects an
 *  immediate send, not "come back in 20 hours". */
export function createTelemetrySchedule(d: ScheduleDeps): { start(): void; stop(): void; sendNow(): void } {
  let initial: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  const flush = () => { if (d.flush) void d.flush().catch(() => { /* flushOutcomes logs its own failures */ }); };
  const send = async () => {
    const outcome = await d.send(d.build());
    if (outcome === 'sent') { d.writeLastSent(d.now()); flush(); }
  };
  const tick = () => {
    if (!d.isEnabled()) { flush(); return; }
    if (d.now() - (d.readLastSent() ?? 0) < MIN_GAP_MS) return;
    void send();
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
    sendNow() {
      if (!d.isEnabled()) return;
      void send();
    },
  };
}
