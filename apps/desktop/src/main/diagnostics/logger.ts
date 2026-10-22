import type { Ring } from './ring';
import type { DiagEvent, DiagLevel } from './types';

export interface LoggerDeps {
  ring: Ring;
  now(): number;
  emit(event: DiagEvent): void;
  /** Optional local mirror (the developer-mode log file). Gets the event WITHOUT `tail`, and its
   *  failures never reach the app or the reporter. */
  sink?(entry: Record<string, unknown>): void;
}

export interface DiagnosticsLogger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

/** The subset of electron-updater's logger contract. */
export interface UpdaterLoggerLike {
  debug(message?: unknown): void;
  info(message?: unknown): void;
  warn(message?: unknown): void;
  error(message?: unknown): void;
}

export function createLogger(deps: LoggerDeps): DiagnosticsLogger {
  let seq = 0;

  const write = (level: DiagLevel, event: string, fields?: Record<string, unknown>): void => {
    try {
      seq += 1;
      const record: DiagEvent = { event, level, seq, at: deps.now() };
      // Snapshot `fields` instead of buffering the CALLER'S object by reference. The reporter
      // holds this record for up to 30s and `send` serializes it later, outside this guard - so
      // if the caller's object mutated into something unserializable in the meantime (an
      // electron-updater error still holding a live request is exactly that shape),
      // JSON.stringify(batch) would throw where the failure carries no `.status`, and the
      // reporter would re-queue the poisoned batch and retry it forever. Reusing the string the
      // ring line needs anyway means one serialization, not two. `tail` was already a copy.
      const fieldsText = fields ? JSON.stringify(fields) : undefined;
      if (fieldsText !== undefined) record.fields = JSON.parse(fieldsText) as Record<string, unknown>;
      // Only errors carry the tail. Attaching it to everything would multiply every
      // batch by the ring size for no diagnostic gain.
      if (level === 'error') record.tail = deps.ring.snapshot();
      deps.ring.push(`[${level}] ${event}${fieldsText ? ` ${fieldsText}` : ''}`);
      try {
        deps.sink?.({ source: 'diagnostics', level, event, seq, at: record.at, ...(record.fields ? { fields: record.fields } : {}) });
      } catch { /* a local mirror must never stop the event reaching the reporter */ }
      deps.emit(record);
    } catch {
      // A logger that throws takes the app with it. Never.
    }
  };

  return {
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  };
}

/**
 * Adapts our event-shaped logger to the message-shaped one electron-updater expects.
 *
 * The library calls `logger.info("Checking for update")` - free text, not an event name.
 * Assigning `createLogger`'s result directly would make every library message its own
 * event name, which is unqueryable. Instead every line becomes `update.lib` with the text
 * in `fields.message`, so the library's output is captured without polluting the namespace.
 */
export function updaterLogger(log: DiagnosticsLogger): UpdaterLoggerLike {
  const text = (m: unknown): string => {
    if (typeof m === 'string') return m;
    try {
      return JSON.stringify(m) ?? String(m);
    } catch {
      // JSON.stringify throws on circular structures and BigInt; fall back to String.
      // Even String() can throw on Symbol, so catch and use a safe placeholder.
      try {
        return String(m);
      } catch {
        return '[unable to serialize]';
      }
    }
  };
  return {
    debug: (m) => log.debug('update.lib', { message: text(m) }),
    info: (m) => log.info('update.lib', { message: text(m) }),
    warn: (m) => log.warn('update.lib', { message: text(m) }),
    error: (m) => log.error('update.lib', { message: text(m) }),
  };
}
