import type { LogEvent } from "./event";

export interface TransportOpts {
  url?: string;
  token?: string;
  maxBatch?: number;
  flushMs?: number;
  timeoutMs?: number;
  /** How many batches may wait behind the one being sent before the oldest is dropped. */
  maxPending?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onDrop?: (count: number, reason: string) => void;
}

export interface Transport {
  readonly enabled: boolean;
  enqueue(e: LogEvent): void;
  flush(): Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createTransport(opts: TransportOpts = {}): Transport {
  const { url, token, maxBatch = 50, flushMs = 2000, timeoutMs = 5000, maxPending = 20, fetchImpl = fetch, sleep = defaultSleep, onDrop } = opts;
  const enabled = Boolean(url && token);
  const endpoint = enabled ? `${url!.replace(/\/+$/, "")}/api/events` : "";
  let queue: LogEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Batches waiting behind the one being sent. Bounded: an insights outage must not grow the heap. */
  const pending: LogEvent[][] = [];
  let inflight: Promise<void> = Promise.resolve();

  async function post(batch: LogEvent[]): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ events: batch }),
        signal: controller.signal,
      });
      if (res.ok) return null;
      return `HTTP ${res.status}`;
    } catch (err) {
      return controller.signal.aborted ? `timeout after ${timeoutMs}ms` : err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
  }

  async function send(batch: LogEvent[]): Promise<void> {
    let reason = await post(batch);
    if (reason && !/^HTTP 4\d\d$/.test(reason)) {
      await sleep(1000);
      reason = await post(batch);
    }
    if (reason) onDrop?.(batch.length, reason);
  }

  function drain(): void {
    if (timer) { clearTimeout(timer); timer = null; }
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    pending.push(batch);
    if (pending.length > maxPending) {
      const oldest = pending.shift()!;
      // `enqueue` runs on the caller's own path — a throwing onDrop must not become the app's exception.
      try {
        onDrop?.(oldest.length, "pending overflow");
      } catch {
        // A logger that throws is worse than a lost drop notice.
      }
    }
    // One chained step per drain. A step whose batch was dropped finds nothing left and no-ops,
    // so the chain always sends exactly what is still in `pending`.
    inflight = inflight.then(() => {
      const next = pending.shift();
      return next ? send(next) : undefined;
    }).catch(() => undefined);
  }

  return {
    enabled,
    enqueue(e) {
      if (!enabled) return;
      queue.push(e);
      if (queue.length >= maxBatch) { drain(); return; }
      if (!timer) {
        timer = setTimeout(drain, flushMs);
        (timer as { unref?: () => void }).unref?.();
      }
    },
    async flush() {
      drain();
      await inflight;
    },
  };
}
