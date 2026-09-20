/** One total request/body timeout across bounded HTTPS-only redirects. */
export async function fetchHttpsOnly(url: string, timeoutMs: number, callerSignal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout;
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    signal.throwIfAborted();
    if (new URL(current).protocol !== 'https:') throw new Error('refusing a non-https hop');
    const response = await fetch(current, { signal, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('redirect response had no Location header');
      current = new URL(location, current).toString();
      continue;
    }
    return response;
  }
  throw new Error('too many redirects');
}
