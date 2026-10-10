/** Public metadata only. No caller headers, redirects or account state. */
export class CacheTransportFailureV3 extends Error {
  constructor(readonly reason: "network" | "http" | "protocol" | "size" | "timeout", message: string, options?: ErrorOptions) {
    super(message, options); this.name = "CacheTransportFailureV3";
  }
}
interface RequestOptions {
  url: string; limit: number; exactSize?: number; etag?: string;
  request: typeof fetch; signal?: AbortSignal; timeoutMs: number;
}
function failure(reason: CacheTransportFailureV3["reason"]): CacheTransportFailureV3 {
  return new CacheTransportFailureV3(reason, "Catalog transport unavailable");
}
export async function fetchCatalogV3(options: RequestOptions): Promise<{ status: 200 | 304; bytes: Uint8Array | null; etag: string | null }> {
  if (!Number.isSafeInteger(options.limit) || options.limit < 0 || options.limit > 32 * 1024 * 1024) throw failure("protocol");
  const timeout = new AbortController(), started = performance.now();
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
  const timer = setTimeout(() => timeout.abort(failure("timeout")), options.timeoutMs);
  const check = () => { signal.throwIfAborted(); if (performance.now() - started >= options.timeoutMs) { timeout.abort(failure("timeout")); signal.throwIfAborted(); } };
  let response: Response | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  // Each outstanding wait owns one detachable abort listener. Reusing a pending
  // abort Promise in repeated races would retain a losing reaction per chunk.
  const wait = <T>(pending: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const fail = (reason: unknown) => { if (!settled) { settled = true; cleanup(); reject(reason); } };
    const onAbort = () => fail(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    // Always consume a late rejection, even when entry check detects abort.
    void pending.then(value => {
      if (settled) return;
      try { check(); settled = true; cleanup(); resolve(value); } catch (error) { fail(error); }
    }, fail);
    try { check(); } catch (error) { fail(error); }
  });
  try {
    check();
    // The client test host also includes Worker types; keep the Node fetch
    // credential restriction explicit without depending on Worker RequestInit.
    const init = { method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal,
      headers: { Accept: options.exactSize === undefined ? "application/json" : "application/octet-stream", "Accept-Encoding": "identity", ...(options.etag ? { "If-None-Match": options.etag } : {}) } } as const;
    const pending = options.request(options.url, init);
    void pending.then(late => {
      // Own fulfilled headers before wait() can reject at its clock check.
      // If completion was already canceled, finally has run: dispose here too.
      response = late;
      if (signal.aborted) void late.body?.cancel().catch(() => undefined);
    }, () => undefined);
    response = await wait(pending);
    if (response.redirected || response.url !== options.url) throw failure("protocol");
    if (response.status !== 200 && response.status !== 304) throw failure("http");
    if (response.status === 304) {
      if (!options.etag || options.exactSize !== undefined || response.headers.get("etag") !== options.etag) throw failure("protocol");
      return { status: 304, bytes: null, etag: options.etag };
    }
    if (!response.body || (response.headers.has("content-encoding") && response.headers.get("content-encoding") !== "identity")) throw failure("protocol");
    const length = response.headers.get("content-length"); let claimed: number | undefined;
    if (length !== null) {
      if (!/^(0|[1-9][0-9]*)$/.test(length) || !Number.isSafeInteger(Number(length))) throw failure("protocol");
      claimed = Number(length); if (claimed > options.limit) throw failure("size");
      if (options.exactSize !== undefined && claimed !== options.exactSize) throw failure("protocol");
    }
    reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
    for (;;) {
      const { done, value } = await wait(reader.read()); if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength > options.limit - total) throw failure("size");
      // Retained allocation is bounded by bytes, not adversarial chunk count.
      // Empty chunks consume no storage; deadlines still run through wait().
      let copied = 0;
      while (copied < value.byteLength) {
        const position = total % 65536;
        if (position === 0) chunks.push(new Uint8Array(Math.min(65536, options.limit - total)));
        const block = chunks[chunks.length - 1];
        const count = Math.min(block.length - position, value.byteLength - copied);
        block.set(value.subarray(copied, copied + count), position);
        total += count; copied += count;
      }
    }
    if ((claimed !== undefined && claimed !== total) || (options.exactSize !== undefined && options.exactSize !== total)) throw failure("protocol");
    const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) {
      const count = Math.min(chunk.length, total - offset); bytes.set(chunk.subarray(0, count), offset); offset += count;
    }
    check(); return { status: 200, bytes, etag: response.headers.get("etag") };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof CacheTransportFailureV3) throw error;
    throw new CacheTransportFailureV3("network", "Catalog transport unavailable", { cause: error });
  } finally {
    clearTimeout(timer);
    if (reader) { void reader.cancel().catch(() => undefined); try { reader.releaseLock(); } catch { /* pending read is canceled; preserve original outcome */ } }
    else if (response?.body) void response.body.cancel().catch(() => undefined);
  }
}
