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
  const timeout = new AbortController(), started = performance.now();
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
  const timer = setTimeout(() => timeout.abort(failure("timeout")), options.timeoutMs);
  const check = () => { signal.throwIfAborted(); if (performance.now() - started >= options.timeoutMs) { timeout.abort(failure("timeout")); signal.throwIfAborted(); } };
  let response: Response | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  // Race even a trusted injected adapter's body read against abort. Cancellation
  // cleanup is best effort and cannot turn a hung cancel() into an unbounded wait.
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort!(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  const wait = async <T>(promise: Promise<T>): Promise<T> => { check(); const value = await Promise.race([promise, aborted]); check(); return value; };
  try {
    check();
    // The client test host also includes Worker types; keep the Node fetch
    // credential restriction explicit without depending on Worker RequestInit.
    const init = { method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal,
      headers: { Accept: options.exactSize === undefined ? "application/json" : "application/octet-stream", "Accept-Encoding": "identity", ...(options.etag ? { "If-None-Match": options.etag } : {}) } } as const;
    const pending = options.request(options.url, init);
    void pending.then(late => { if (signal.aborted) void late.body?.cancel().catch(() => undefined); }, () => undefined);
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
      total += value.byteLength; chunks.push(new Uint8Array(value));
    }
    if ((claimed !== undefined && claimed !== total) || (options.exactSize !== undefined && options.exactSize !== total)) throw failure("protocol");
    const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    check(); return { status: 200, bytes, etag: response.headers.get("etag") };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof CacheTransportFailureV3) throw error;
    throw new CacheTransportFailureV3("network", "Catalog transport unavailable", { cause: error });
  } finally {
    clearTimeout(timer); signal.removeEventListener("abort", onAbort);
    if (reader) { void reader.cancel().catch(() => undefined); try { reader.releaseLock(); } catch { /* pending read is canceled; preserve original outcome */ } }
    else if (response?.body) void response.body.cancel().catch(() => undefined);
  }
}
