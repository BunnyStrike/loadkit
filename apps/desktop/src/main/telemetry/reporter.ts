import type { Heartbeat } from './heartbeat';

export const TELEMETRY_ENDPOINT = 'https://api.getloadkit.com/api/v1/telemetry';
export type SendOutcome = 'sent' | 'dropped' | 'busy';

/** One send at a time, one attempt per tick, never throws, never queues. Anything but a 2xx is
 *  dropped — the next scheduled tick is the retry, and a heartbeat is not worth more than that. */
export function createTelemetryReporter(d: { endpoint: string; fetchImpl: typeof fetch; log(msg: string): void; timeoutMs?: number }): { send(hb: Heartbeat): Promise<SendOutcome> } {
  const timeoutMs = d.timeoutMs ?? 10_000;
  let inFlight = false;
  return {
    async send(hb) {
      if (inFlight) return 'busy';
      inFlight = true;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
      try {
        const fetchPromise = d.fetchImpl(d.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(hb),
          signal: controller.signal,
        });
        const res = await Promise.race([
          fetchPromise,
          new Promise<never>((_, reject) => {
            controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? new Error('timeout')), { once: true });
          }),
        ]);
        if (res.ok) return 'sent';
        d.log(`[telemetry] heartbeat refused: HTTP ${res.status}`);
        return 'dropped';
      } catch (err) {
        d.log(`[telemetry] heartbeat failed: ${err instanceof Error ? err.message : String(err)}`);
        return 'dropped';
      } finally {
        clearTimeout(timer);
        inFlight = false;
      }
    },
  };
}
