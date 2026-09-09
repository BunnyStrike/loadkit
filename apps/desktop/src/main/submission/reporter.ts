import type { TipContext, TipDraft, TipResult } from '../../shared/submission';

export const SUBMISSION_ENDPOINT = 'https://api.getloadkit.com/api/v1/submissions';

/** One send at a time, never throws. Unlike the heartbeat there is no next tick to retry on, so
 *  the outcome is surfaced to the person who wrote the tip rather than silently dropped. */
export function createTipReporter(d: { endpoint: string; fetchImpl: typeof fetch; log(msg: string): void; timeoutMs?: number }) {
  const timeoutMs = d.timeoutMs ?? 15_000;
  return {
    async send(draft: TipDraft, context: TipContext | null): Promise<TipResult> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
      try {
        const res = await d.fetchImpl(d.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...draft,
            source: 'desktop',
            // The app measured this on the machine it is running on, so it is observed rather
            // than claimed. Only a direct POST may say this.
            contextSource: 'observed',
            context,
            website: '',
          }),
          signal: controller.signal,
        });
        if (res.ok) return { ok: true };
        if (res.status === 429) return { ok: false, error: 'rate-limited' };
        d.log(`[submission] refused: HTTP ${res.status}`);
        return { ok: false, error: 'refused' };
      } catch (err) {
        d.log(`[submission] failed: ${err instanceof Error ? err.message : String(err)}`);
        return { ok: false, error: 'network' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
