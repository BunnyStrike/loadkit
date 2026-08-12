import type { DiagBatch, DiagEvent } from './types';

export interface ReporterDeps {
  /** Absent means diagnostics are off. Nothing is buffered and nothing is sent. */
  token: string | undefined;
  deviceId: string;
  sessionId: string;
  appVersion: string;
  platform: string;
  maxBuffered: number;
  send(batch: DiagBatch): Promise<void>;
  /** Where a dropped-batch warning goes. Injected rather than reaching for `console` directly so
   *  the test can assert the warning fires without stubbing a global. Defaults to console.warn. */
  warn?(message: string): void;
}

export interface Reporter {
  record(event: DiagEvent): void;
  flush(): Promise<void>;
  pending(): number;
}

export function createReporter(deps: ReporterDeps): Reporter {
  const enabled = typeof deps.token === 'string' && deps.token.length > 0;
  const buffer: DiagEvent[] = [];
  const warn = deps.warn ?? ((message: string) => { console.warn(message); });

  return {
    record(event) {
      if (!enabled) return;
      buffer.push(event);
      // Drop oldest. An offline device must stay bounded, and the newest events are
      // the ones describing whatever is happening now.
      if (buffer.length > deps.maxBuffered) buffer.splice(0, buffer.length - deps.maxBuffered);
    },

    pending() {
      return buffer.length;
    },

    async flush() {
      if (!enabled || buffer.length === 0) return;
      // Emptying the buffer synchronously - BEFORE the first await - is load-bearing, not a
      // style choice. Flushes overlap (the 30s timer and an error event can both fire), and if
      // the second flush read a buffer the first had not yet cleared, both would send the same
      // events and one of them would then unshift duplicates back on failure. Taking the events
      // out in one synchronous step means a concurrent flush sees an empty buffer and returns.
      const events = buffer.splice(0, buffer.length);
      try {
        await deps.send({
          deviceId: deps.deviceId,
          sessionId: deps.sessionId,
          appVersion: deps.appVersion,
          platform: deps.platform,
          events,
        });
      } catch (err: unknown) {
        const status = (err as { status?: number } | undefined)?.status;
        // 4xx means the server understood and refused. Retrying an unacceptable batch
        // forever is a loop that never drains, so drop it.
        if (typeof status === 'number' && status >= 400 && status < 500) {
          // But say so. 401 is a 4xx: if this device's token does not match the box's, EVERY
          // batch is discarded forever and the operator's read returns `{"events":[]}` - which
          // looks exactly like "the device is healthy and had nothing to say". Console is not
          // visible in Game Mode, but it IS visible when the app is launched over SSH, which is
          // how you debug a device whose diagnostics are themselves broken.
          warn(`[loadkit] diagnostics batch refused (${status}) - ${events.length} events dropped`);
          return;
        }
        // Anything else is probably transient. Put them back, oldest first, still capped.
        buffer.unshift(...events);
        if (buffer.length > deps.maxBuffered) buffer.splice(0, buffer.length - deps.maxBuffered);
      }
    },
  };
}
