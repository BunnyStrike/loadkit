import { describe, expect, it, vi } from "vitest";
import { breadcrumb, runWithContext, setContext } from "./context";
import type { LogEvent } from "./event";
import { createLogger, envFromProcess, getLogger, setDefaultLogger, softFail } from "./logger";
import type { Transport } from "./transport";

function fakeTransport() {
  const shipped: LogEvent[] = [];
  const t: Transport = { enabled: true, enqueue: (e) => { shipped.push(e); }, flush: async () => {} };
  return { t, shipped };
}

describe("createLogger", () => {
  it("writes every level to stdout, ships only warn/error/track", () => {
    const lines: string[] = [];
    const { t, shipped } = fakeTransport();
    const log = createLogger({ app: "a", env: "prod", release: "abc", transport: t, stdout: (l) => lines.push(l) });
    log.debug("d", "x"); log.info("i", "x"); log.warn("w", "x"); log.error("e", "x"); log.track("signup", { plan: "pro" });
    expect(lines).toHaveLength(5);
    expect(shipped.map((e) => e.scope)).toEqual(["w", "e", "signup"]);
    expect(shipped[2]).toMatchObject({ kind: "track", level: "info", app: "a", env: "prod", release: "abc" });
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: "debug", scope: "d", message: "x", fingerprint: expect.stringMatching(/^[0-9a-f]{40}$/) });
  });

  it("attaches context, breadcrumbs and scrubbed attrs to warn/error", () => {
    const { t, shipped } = fakeTransport();
    const log = createLogger({ app: "a", transport: t, stdout: () => {} });
    runWithContext({ requestId: "r1" }, () => {
      setContext({ tenant: "otc", userId: "u9" });
      breadcrumb("ai.ask", { model: "m" });
      log.warn("s", "user a@b.co failed", { password: "p", n: 1 });
    });
    expect(shipped[0]).toMatchObject({
      requestId: "r1", tenant: "otc", userId: "u9",
      message: "user [redacted] failed", attrs: { password: "[redacted]", n: 1 },
      breadcrumbs: [{ scope: "ai.ask", attrs: { model: "m" } }],
    });
  });

  it("captureError records name/message/stack and fingerprints on the top frame", () => {
    const { t, shipped } = fakeTransport();
    const log = createLogger({ app: "a", transport: t, stdout: () => {} });
    const err = new TypeError("bad thing 42");
    log.captureError(err, { route: "/x" });
    expect(shipped[0]).toMatchObject({ level: "error", scope: "error", message: "bad thing 42", error: { name: "TypeError", message: "bad thing 42" }, attrs: { route: "/x" } });
    expect(shipped[0]!.error!.stack).toContain("TypeError");
  });

  it("scrubs the shipped error.stack, not just the message", () => {
    const { t, shipped } = fakeTransport();
    const log = createLogger({ app: "a", transport: t, stdout: () => {} });
    log.captureError(new Error("key sk_live_abcdefghijklmnop for a@b.co"));
    const stack = shipped[0]!.error!.stack!;
    expect(stack).not.toContain("sk_live");
    expect(stack).not.toContain("a@b.co");
    expect(stack).toContain("[redacted]");
    expect(shipped[0]!.message).not.toContain("sk_live");
  });

  it("survives a circular non-Error throw instead of throwing out of the logger", () => {
    const { t, shipped } = fakeTransport();
    const log = createLogger({ app: "a", transport: t, stdout: () => {} });
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(() => log.captureError(circular)).not.toThrow();
    expect(shipped[0]!.error).toMatchObject({ name: "Error", message: "[object Object]" });
  });

  it("softFail returns the fallback and emits a warn with the error", async () => {
    const { t, shipped } = fakeTransport();
    const log = createLogger({ app: "a", transport: t, stdout: () => {} });
    const v = await log.softFail("recommend.pick", async () => { throw new Error("model down"); }, [] as number[], { story: 3 });
    expect(v).toEqual([]);
    expect(shipped[0]).toMatchObject({ level: "warn", scope: "recommend.pick", message: "soft-failed: model down", error: { message: "model down" }, attrs: { story: 3 } });
    const ok = await log.softFail("x", () => 7, 0);
    expect(ok).toBe(7);
    expect(shipped).toHaveLength(1);
  });

  it("standalone helpers use the default logger", async () => {
    const { t, shipped } = fakeTransport();
    setDefaultLogger(createLogger({ app: "dflt", transport: t, stdout: () => {} }));
    await softFail("s", () => { throw new Error("x"); }, null);
    expect(shipped[0]?.app).toBe("dflt");
    setDefaultLogger(null);
    expect(getLogger().app).toBe("unconfigured");
  });

  it("envFromProcess reads NOVALITE_* and INSIGHTS_*", () => {
    try {
      vi.stubEnv("NOVALITE_ENV", "prod"); vi.stubEnv("NOVALITE_RELEASE", "sha1"); vi.stubEnv("NOVALITE_APP", "z");
      vi.stubEnv("INSIGHTS_URL", "http://i"); vi.stubEnv("INSIGHTS_TOKEN", "t");
      expect(envFromProcess()).toEqual({ env: "prod", release: "sha1", app: "z", url: "http://i", token: "t" });
      vi.stubEnv("NOVALITE_ENV", "weird");
      expect(envFromProcess().env).toBe("dev");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("writes a transport drop to stdout and never recurses into the transport", async () => {
    try {
      vi.stubEnv("INSIGHTS_URL", "http://insights.test");
      vi.stubEnv("INSIGHTS_TOKEN", "T");
      const fetchImpl = vi.fn(async () => new Response("", { status: 401 }));
      vi.stubGlobal("fetch", fetchImpl);
      const lines: string[] = [];
      const log = createLogger({ app: "a", stdout: (l) => lines.push(l) });
      log.warn("w", "x");
      await log.flush();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const parsed = lines.map((l) => JSON.parse(l));
      expect(parsed[0]).toMatchObject({ level: "warn", scope: "w" });
      expect(parsed[1]).toMatchObject({ app: "a", level: "warn", scope: "log.transport", message: "dropped events", dropped: 1, reason: "HTTP 401" });
      expect(lines).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
