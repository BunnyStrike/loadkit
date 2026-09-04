import { describe, expect, it, vi } from "vitest";
import { breadcrumb, currentContext } from "./context";
import type { LogEvent } from "./event";
import { createInstrumentation, safePath, withLog } from "./instrumentation";
import { createLogger, setDefaultLogger } from "./logger";
import type { Transport } from "./transport";

function fake() {
  const shipped: LogEvent[] = [];
  const t: Transport = { enabled: true, enqueue: (e) => { shipped.push(e); }, flush: async () => {} };
  return { logger: createLogger({ app: "a", transport: t, stdout: () => {} }), shipped };
}

describe("createInstrumentation", () => {
  it("register hooks uncaughtException and unhandledRejection once", () => {
    const { logger, shipped } = fake();
    const handlers: Record<string, (e: unknown) => void> = {};
    const proc = { on: vi.fn((ev: string, fn: (e: unknown) => void) => { handlers[ev] = fn; return proc; }) } as any;
    const inst = createInstrumentation({ app: "a", logger, proc });
    inst.register(); inst.register();
    expect(proc.on).toHaveBeenCalledTimes(3); // uncaughtException, unhandledRejection, beforeExit
    handlers.uncaughtException!(new Error("boom"));
    handlers.unhandledRejection!("nope");
    expect(shipped.map((e) => e.attrs?.hook)).toEqual(["uncaughtException", "unhandledRejection"]);
  });

  it("onRequestError captures with route context and request id", async () => {
    const { logger, shipped } = fake();
    const inst = createInstrumentation({ app: "a", logger });
    await inst.onRequestError(new Error("500"), { path: "/api/x", method: "POST", headers: { "x-request-id": "rid" } }, { routePath: "/api/x", routeType: "route" });
    expect(shipped[0]).toMatchObject({ level: "error", message: "500", attrs: { path: "/api/x", method: "POST", routePath: "/api/x", routeType: "route" }, requestId: "rid" });
  });
});

describe("withLog", () => {
  it("runs the handler in a request context and captures a throw", async () => {
    const { logger, shipped } = fake();
    setDefaultLogger(logger);
    const ok = withLog(async () => { breadcrumb("in", {}); return Response.json({ id: currentContext().requestId }); });
    const res = await ok(new Request("http://x/p", { headers: { "x-request-id": "r7" } }));
    expect((await res.json()).id).toBe("r7");
    const bad = withLog(async () => { breadcrumb("before", {}); throw new Error("kaboom"); });
    await expect(bad(new Request("http://x/q", { method: "POST" }))).rejects.toThrow("kaboom");
    expect(shipped[0]).toMatchObject({ level: "error", message: "kaboom", attrs: { path: "/q", method: "POST" }, breadcrumbs: [{ scope: "before" }] });
    setDefaultLogger(null);
  });

  it("accepts a handler typed on a Request subclass", async () => {
    class Sub extends Request { extra = 1; }
    const h = withLog(async (req: Sub) => Response.json({ extra: req.extra }));
    const res = await h(new Sub("http://x/z"));
    expect((await res.json()).extra).toBe(1);
  });
});

describe("safePath", () => {
  it("returns the pathname of a real request", () => {
    expect(safePath(new Request("https://x.io/a/b?c=1"))).toBe("/a/b");
  });
  it("returns ? rather than throwing when url is missing or unparseable", () => {
    expect(safePath({})).toBe("?");
    expect(safePath({ url: "not a url" })).toBe("?");
  });
  it("returns ? when reading req.url throws", () => {
    const req = new Request("https://x.io/a");
    Object.defineProperty(req, "url", { get() { throw new Error("no url here"); } });
    expect(() => safePath(req)).not.toThrow();
    expect(safePath(req)).toBe("?");
  });
  it("withLog still captures the error when the path cannot be read", async () => {
    const { logger, shipped } = fake();
    setDefaultLogger(logger);
    try {
      const req = new Request("https://x.io/a", { method: "POST" });
      Object.defineProperty(req, "url", { get() { throw new Error("no url here"); } });
      const handler = withLog(async () => { throw new Error("route blew up"); });
      await expect(handler(req)).rejects.toThrow("route blew up");
      expect(shipped[0]).toMatchObject({ level: "error", message: "route blew up", attrs: { path: "?", method: "POST" } });
    } finally {
      setDefaultLogger(null);
    }
  });
});
