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
}

export interface Reporter {
  record(event: DiagEvent): void;
  flush(): Promise<void>;
  pending(): number;
}

export function createReporter(deps: ReporterDeps): Reporter {
  const enabled = typeof deps.token === 'string' && deps.token.length > 0;
  const buffer: DiagEvent[] = [];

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
        if (typeof status === 'number' && status >= 400 && status < 500) return;
        // Anything else is probably transient. Put them back, oldest first, still capped.
        buffer.unshift(...events);
        if (buffer.length > deps.maxBuffered) buffer.splice(0, buffer.length - deps.maxBuffered);
      }
    },
  };
}
