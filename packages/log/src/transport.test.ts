import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogEvent } from "./event";
import { createTransport } from "./transport";

const ev = (i: number): LogEvent => ({
  ts: "2026-09-04T00:00:00.000Z", app: "a", env: "dev", source: "server", level: "warn", kind: "log",
  scope: "s", message: `m${i}`, fingerprint: "f",
});
const ok = () => Promise.resolve(new Response("{}", { status: 200 }));

describe("createTransport", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is a no-op without url or token", async () => {
    const fetchImpl = vi.fn(ok);
    const t = createTransport({ fetchImpl });
    expect(t.enabled).toBe(false);
    t.enqueue(ev(1));
    await t.flush();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("flushes on batch size and posts the batch with the bearer token", async () => {
    const fetchImpl = vi.fn(ok);
    const t = createTransport({ url: "http://insights:3000/", token: "T", maxBatch: 2, fetchImpl });
    t.enqueue(ev(1));
    expect(fetchImpl).not.toHaveBeenCalled();
    t.enqueue(ev(2));
    await t.flush();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = (fetchImpl.mock.calls[0] as unknown) as [string, RequestInit];
    expect(call[0]).toBe("http://insights:3000/api/events");
    expect(call[1]?.headers).toMatchObject({ authorization: "Bearer T", "content-type": "application/json" });
    expect(JSON.parse(call[1]?.body as string).events).toHaveLength(2);
  });

  it("flushes on the timer", async () => {
    const fetchImpl = vi.fn(ok);
    const t = createTransport({ url: "http://i", token: "T", flushMs: 2000, fetchImpl });
    t.enqueue(ev(1));
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchImpl).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries once after 1s on a 5xx or network error, then drops", async () => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error("ECONNREFUSED")).mockResolvedValueOnce(new Response("", { status: 503 }));
    const sleep = vi.fn(() => Promise.resolve());
    const onDrop = vi.fn();
    const t = createTransport({ url: "http://i", token: "T", fetchImpl, sleep, onDrop });
    t.enqueue(ev(1));
    await t.flush();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(onDrop).toHaveBeenCalledWith(1, "HTTP 503");
  });

  it("drops without retry on a 4xx and never throws", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response("", { status: 401 })));
    const onDrop = vi.fn();
    const t = createTransport({ url: "http://i", token: "bad", fetchImpl, onDrop });
    t.enqueue(ev(1));
    await expect(t.flush()).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith(1, "HTTP 401");
  });

  it("aborts a stalled request after timeoutMs, retries once, then drops", async () => {
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    const sleep = vi.fn(() => Promise.resolve());
    const onDrop = vi.fn();
    const t = createTransport({ url: "http://i", token: "T", timeoutMs: 5000, fetchImpl: fetchImpl as unknown as typeof fetch, sleep, onDrop });
    t.enqueue(ev(1));
    const flushed = t.flush();
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    await flushed;
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onDrop).toHaveBeenCalledWith(1, "timeout after 5000ms");
  });
  it("drops the OLDEST pending batch once maxPending is exceeded", async () => {
    const fetchImpl = vi.fn(ok);
    const onDrop = vi.fn();
    const t = createTransport({ url: "http://i", token: "T", maxBatch: 1, maxPending: 2, fetchImpl, onDrop });
    for (let i = 1; i <= 5; i++) t.enqueue(ev(i));
    expect(onDrop).toHaveBeenCalledTimes(3);
    expect(onDrop).toHaveBeenCalledWith(1, "pending overflow");
    await t.flush();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const sent = fetchImpl.mock.calls.map((c) => JSON.parse(((c as unknown as [string, RequestInit])[1].body as string)).events[0].message);
    expect(sent).toEqual(["m4", "m5"]);
  });

  it("defaults the pending bound to 20 batches", async () => {
    const fetchImpl = vi.fn(ok);
    const onDrop = vi.fn();
    const t = createTransport({ url: "http://i", token: "T", maxBatch: 1, fetchImpl, onDrop });
    for (let i = 1; i <= 20; i++) t.enqueue(ev(i));
    expect(onDrop).not.toHaveBeenCalled();
    t.enqueue(ev(21));
    t.enqueue(ev(22));
    expect(onDrop.mock.calls).toEqual([[1, "pending overflow"], [1, "pending overflow"]]);
    await t.flush();
  });

  it("an onDrop that throws does not reject flush and does not stop the next batch", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValue(new Response("{}", { status: 200 }));
    const onDrop = vi.fn(() => { throw new Error("onDrop is broken"); });
    const t = createTransport({ url: "http://i", token: "T", maxBatch: 1, fetchImpl: fetchImpl as unknown as typeof fetch, onDrop });
    t.enqueue(ev(1));
    await expect(t.flush()).resolves.toBeUndefined();
    expect(onDrop).toHaveBeenCalledWith(1, "HTTP 401");
    t.enqueue(ev(2));
    await expect(t.flush()).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
