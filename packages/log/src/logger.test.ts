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
    vi.stubEnv("NOVALITE_ENV", "prod"); vi.stubEnv("NOVALITE_RELEASE", "sha1"); vi.stubEnv("NOVALITE_APP", "z");
    vi.stubEnv("INSIGHTS_URL", "http://i"); vi.stubEnv("INSIGHTS_TOKEN", "t");
    expect(envFromProcess()).toEqual({ env: "prod", release: "sha1", app: "z", url: "http://i", token: "t" });
    vi.stubEnv("NOVALITE_ENV", "weird");
    expect(envFromProcess().env).toBe("dev");
    vi.unstubAllEnvs();
  });
});
