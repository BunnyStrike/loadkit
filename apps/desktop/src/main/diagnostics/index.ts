import { randomUUID } from 'node:crypto';
import { createRing } from './ring';
import { createLogger, updaterLogger, type DiagnosticsLogger, type UpdaterLoggerLike } from './logger';
import { createReporter, type Reporter } from './reporter';
import { resolveDeviceId } from './device-id';
import type { DiagBatch } from './types';

export { updaterLogger };
export type { DiagnosticsLogger, UpdaterLoggerLike };

const RING_LINES = 200;
const MAX_BUFFERED = 500;
const FLUSH_MS = 30_000;

export interface DiagnosticsOptions {
  token: string | undefined;
  endpoint: string;
  appVersion: string;
  platform: string;
  readDeviceId(): string | null;
  writeDeviceId(id: string): void;
  onFlushTimer(fn: () => void, ms: number): void;
}

export interface Diagnostics {
  log: DiagnosticsLogger;
  flush(): Promise<void>;
}

export function initDiagnostics(opts: DiagnosticsOptions): Diagnostics {
  const ring = createRing(RING_LINES);
  const reporter: Reporter = createReporter({
    token: opts.token,
    deviceId: resolveDeviceId({
      read: opts.readDeviceId,
      write: opts.writeDeviceId,
      generate: () => randomUUID(),
    }),
    sessionId: randomUUID(),
    appVersion: opts.appVersion,
    platform: opts.platform,
    maxBuffered: MAX_BUFFERED,
    send: async (batch: DiagBatch) => {
      const res = await fetch(opts.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.token ?? ''}` },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(15_000),
      });
      // Surface the status so the reporter can tell "refused" from "unreachable".
      if (!res.ok) throw Object.assign(new Error(`ingest ${res.status}`), { status: res.status });
    },
  });

  const log = createLogger({
    ring,
    now: () => Date.now(),
    emit: (event) => reporter.record(event),
  });

  const flush = (): Promise<void> => reporter.flush().catch(() => undefined);
  opts.onFlushTimer(() => { void flush(); }, FLUSH_MS);

  return { log, flush };
}
