export type DiagLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * One thing that happened. `event` is a dotted, hierarchical name (`update.check.started`,
 * `apply.failed`) so a query can select a whole subsystem by prefix without maintaining an
 * enum. `tail` carries recent output and is present ONLY on error events.
 */
export interface DiagEvent {
  event: string;
  level: DiagLevel;
  /** Monotonic within a session. Orders events that share a millisecond. */
  seq: number;
  at: number;
  fields?: Record<string, unknown>;
  tail?: string[];
}

/** What a device POSTs. The device identifies itself once per batch, not per event. */
export interface DiagBatch {
  deviceId: string;
  sessionId: string;
  appVersion: string;
  platform: string;
  events: DiagEvent[];
}
