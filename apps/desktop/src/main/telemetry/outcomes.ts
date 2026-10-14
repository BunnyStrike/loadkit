import { ERROR_CODES, type ErrorCode } from '@rig/catalog/content-checks';

export const OUTCOMES_ENDPOINT = 'https://api.getloadkit.com/api/v1/telemetry/outcomes';
export const OUTCOME_BATCH = 50;
const MAX_BATCHES_PER_FLUSH = 4;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const RUNNER_RE = /^[a-z0-9-]{1,32}$/;
const RUNNER_VERSION_RE = /^[0-9A-Za-z.+_-]{1,32}$/;
const STORES = ['steam', 'epic', 'gog', 'battlenet'] as const;
const CHECKS = ['apply', 'revert', 'download'] as const;

/** Exactly the server's item keys. No paths, usernames, account ids or free text can be expressed. */
export interface QueuedOutcome {
  releaseVersion: number;
  recipeId: string;
  check: (typeof CHECKS)[number];
  outcome: 'pass' | 'fail';
  errorCode: ErrorCode | null;
  store: (typeof STORES)[number];
  executableSha256?: string;
  runner?: string;
  runnerVersion?: string;
}

/** Rebuilds an item from known keys only, lower-casing ids and dropping optional fields the server
 *  would reject. Returns null when a required field is unusable, so a bad item can never poison a batch. */
export function sanitizeOutcome(raw: unknown): QueuedOutcome | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const recipeId = typeof o.recipeId === 'string' ? o.recipeId.toLowerCase() : '';
  if (typeof o.releaseVersion !== 'number' || !Number.isInteger(o.releaseVersion) || o.releaseVersion < 1) return null;
  if (!UUID_RE.test(recipeId)) return null;
  if (!CHECKS.includes(o.check as never) || (o.outcome !== 'pass' && o.outcome !== 'fail')) return null;
  if (!STORES.includes(o.store as never)) return null;
  if (o.errorCode !== null && !(ERROR_CODES as readonly string[]).includes(o.errorCode as string)) return null;
  const item: QueuedOutcome = {
    releaseVersion: o.releaseVersion, recipeId, check: o.check as QueuedOutcome['check'], outcome: o.outcome,
    errorCode: o.errorCode as ErrorCode | null, store: o.store as QueuedOutcome['store'],
  };
  if (typeof o.executableSha256 === 'string' && SHA256_RE.test(o.executableSha256.toLowerCase())) item.executableSha256 = o.executableSha256.toLowerCase();
  if (typeof o.runner === 'string' && RUNNER_RE.test(o.runner)) item.runner = o.runner;
  if (typeof o.runnerVersion === 'string' && RUNNER_VERSION_RE.test(o.runnerVersion)) item.runnerVersion = o.runnerVersion;
  return item;
}

export interface OutcomeQueue {
  record(o: QueuedOutcome): void;
  take(n: number): QueuedOutcome[];
  restore(items: QueuedOutcome[]): void;
  clear(): void;
}

export function createOutcomeQueue(d: {
  path: string;
  fs: { readText(p: string): string | null; writeText(p: string, s: string): void };
  max?: number;
  log?(msg: string): void;
}): OutcomeQueue {
  const max = d.max ?? 200;
  const log = d.log ?? (() => {});
  const load = (): QueuedOutcome[] => {
    let raw: string | null;
    try { raw = d.fs.readText(d.path); } catch { return []; }
    if (raw === null) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error('not an array');
      return parsed.map(sanitizeOutcome).filter((x): x is QueuedOutcome => x !== null);
    } catch {
      try { d.fs.writeText(d.path, '[]'); } catch { /* best effort */ }
      return [];
    }
  };
  const save = (items: QueuedOutcome[]) => d.fs.writeText(d.path, JSON.stringify(items.slice(-max)));
  const safely = (what: string, fn: () => void) => {
    try { fn(); } catch (err) { log(`[telemetry] outcome queue ${what} failed: ${err instanceof Error ? err.message : String(err)}`); }
  };
  return {
    record(o) {
      safely('record', () => {
        const item = sanitizeOutcome(o);
        if (item) save([...load(), item]);
      });
    },
    take(n) {
      let taken: QueuedOutcome[] = [];
      safely('take', () => {
        const items = load();
        taken = items.slice(0, n);
        if (taken.length > 0) save(items.slice(n));
      });
      return taken;
    },
    restore(items) {
      safely('restore', () => {
        const clean = items.map(sanitizeOutcome).filter((x): x is QueuedOutcome => x !== null);
        if (clean.length > 0) save([...clean, ...load()]);
      });
    },
    clear() { safely('clear', () => save([])); },
  };
}

export type FlushResult = 'sent' | 'skipped' | 'dropped' | 'retry';

/** Sends queued outcomes in batches of <= 50. Consent is checked before every batch (and the queue is
 *  wiped when it is off), and again before restoring after a failure, so nothing queued under a
 *  consent or install id that no longer applies is ever sent or resurrected. 2xx removes the batch,
 *  400/413/other 4xx drops it (no retry loop), 429/5xx/network error puts it back. */
export async function flushOutcomes(d: {
  queue: OutcomeQueue;
  consentEnabled(): boolean;
  envelope(): { installId: string; appVersion: string; platform: string; deviceClass: string };
  fetchImpl: typeof fetch;
  log(msg: string): void;
  epoch?(): number;
  timeoutMs?: number;
}): Promise<FlushResult> {
  let result: FlushResult = 'skipped';
  for (let i = 0; i < MAX_BATCHES_PER_FLUSH; i++) {
    if (!d.consentEnabled()) { d.queue.clear(); return 'skipped'; }
    const items = d.queue.take(OUTCOME_BATCH);
    if (items.length === 0) return result;
    const epoch = d.epoch?.();
    const env = d.envelope();
    const body = JSON.stringify({ installId: env.installId.toLowerCase(), appVersion: env.appVersion, platform: env.platform, deviceClass: env.deviceClass, outcomes: items });
    const stillValid = () => d.consentEnabled() && (d.epoch === undefined || d.epoch() === epoch);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), d.timeoutMs ?? 10_000);
    try {
      const res = await d.fetchImpl(OUTCOMES_ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: controller.signal });
      if (res.status >= 200 && res.status < 300) { result = 'sent'; continue; }
      if (res.status === 429 || res.status >= 500) {
        d.log(`[telemetry] outcomes deferred: HTTP ${res.status}`);
        if (stillValid()) d.queue.restore(items);
        return 'retry';
      }
      d.log(`[telemetry] outcomes refused: HTTP ${res.status}`);
      return 'dropped';
    } catch (err) {
      d.log(`[telemetry] outcomes failed: ${err instanceof Error ? err.message : String(err)}`);
      if (stillValid()) d.queue.restore(items);
      return 'retry';
    } finally {
      clearTimeout(timer);
    }
  }
  return result;
}

/** The automatic pre-launch refusal that never attempted a write is not an outcome. */
const NOT_ATTEMPTED = /^This fix needs a person/;

/** Builds the queue item for one finished apply/revert, or null when nothing should be recorded:
 *  no numeric signed-catalog release, a store the server does not know, or a refusal that never
 *  touched the game. Only `reason` is mapped (through outcomeErrorCode) and never stored. */
export function buildOutcome(i: {
  check: 'apply' | 'revert';
  result: { ok: boolean; reason?: string };
  recipeId: string;
  gameKey: string;
  releaseVersion: unknown;
  runtime?: { runner?: string; runnerVersion?: string } | null;
  errorCodeFor(reason: string): ErrorCode;
}): QueuedOutcome | null {
  if (typeof i.releaseVersion !== 'number') return null;
  if (!i.result.ok && NOT_ATTEMPTED.test(i.result.reason ?? '')) return null;
  const store = i.gameKey.split(':')[0];
  return sanitizeOutcome({
    releaseVersion: i.releaseVersion, recipeId: i.recipeId, check: i.check, store,
    outcome: i.result.ok ? 'pass' : 'fail',
    errorCode: i.result.ok ? null : i.errorCodeFor(i.result.reason ?? ''),
    runner: i.runtime?.runner, runnerVersion: i.runtime?.runnerVersion,
  });
}
