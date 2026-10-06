// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { fetchHttpsOnly } from './fetch-https';
afterEach(() => vi.unstubAllGlobals());
it('keeps one total timeout and caller cancellation through every redirect and the returned body', async () => {
  const signals: AbortSignal[] = [], stop = new AbortController();
  vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
    signals.push(options.signal);
    if (signals.length === 1) return new Response(null, { status: 302, headers: { location: 'https://example.com/next' } });
    return { status: 200, text: () => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })) };
  }));
  const response = await fetchHttpsOnly('https://example.com/start', 1000, stop.signal);
  expect(signals[0]).toBe(signals[1]);
  const body = response.text(); stop.abort(); await expect(body).rejects.toThrow();
  expect(signals[1].aborted).toBe(true);
});
it('rejects insecure redirect hops without requesting them', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://example.com/unsafe' } }));
  vi.stubGlobal('fetch', fetch);
  await expect(fetchHttpsOnly('https://example.com/start', 1000)).rejects.toThrow('non-https');
  expect(fetch).toHaveBeenCalledTimes(1);
});
