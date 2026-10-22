import { randomUUID } from 'node:crypto';
import { createRing } from './ring';
import { createLogger, updaterLogger, type DiagnosticsLogger, type UpdaterLoggerLike } from './logger';
import { createReporter, type Reporter } from './reporter';
import { resolveDeviceId } from './device-id';
import { resolveDiagnosticsToken } from './token';
import type { DiagBatch } from './types';

export { updaterLogger, resolveDiagnosticsToken };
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
  /** Optional local mirror of every event (developer-mode log file); see LoggerDeps.sink. */
  sink?(entry: Record<string, unknown>): void;
}

export interface Diagnostics {
  log: DiagnosticsLogger;
  flush(): Promise<void>;
}

/**
 * Serialize a batch, turning a serialization failure into a DROP rather than a retry.
 *
 * `JSON.stringify` throwing here is the one failure mode the reporter cannot reason about on its
 * own: a plain throw carries no `.status`, which it reads as "transient", so it would re-queue
 * the same unserializable batch and retry it forever - a loop that never drains and permanently
 * blocks every later event behind it. A batch that cannot be serialized now will not serialize
 * on the next attempt either, so it is tagged 400: refused, drop it. `logger.ts` already
 * snapshots `fields` at write time so this should be unreachable; it is the second line of that
 * defence, not the first.
 *
 * Exported for the test - it is the only way to reach this branch without a real transport.
 */
export function encodeBatch(batch: DiagBatch): string {
  try {
    return JSON.stringify(batch);
  } catch (err: unknown) {
    throw Object.assign(new Error(`unserializable diagnostics batch: ${String(err)}`), { status: 400 });
  }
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
        body: encodeBatch(batch),
        signal: AbortSignal.timeout(15_000),
      });
      // Surface the status so the reporter can tell "refused" from "unreachable".
      if (!res.ok) throw Object.assign(new Error(`ingest ${res.status}`), { status: res.status });
    },
  });

  const flush = (): Promise<void> => reporter.flush().catch(() => undefined);

  const log = createLogger({
    ring,
    now: () => Date.now(),
    sink: opts.sink,
    emit: (event) => {
      reporter.record(event);
      // Flush immediately on an error (spec §3.4). Waiting out the rest of a 30s window is
      // exactly the wrong behaviour for the case this exists for: the device is in trouble and
      // may be about to hang, be force-quit, or lose power, and the error - the one event
      // carrying `tail` - is the one that must not be the thing still sitting in the buffer.
      // Fire-and-forget: `flush` already swallows its own failures, and an emit that awaited a
      // network call would put the transport back on the app's path, which §3.4 forbids.
      if (event.level === 'error') void flush();
    },
  });

  opts.onFlushTimer(() => { void flush(); }, FLUSH_MS);

  return { log, flush };
}
