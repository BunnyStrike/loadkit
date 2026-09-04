import { describe, expect, it } from "vitest";
import { BREADCRUMB_LIMIT, breadcrumb, currentContext, runWithContext, setContext, takeBreadcrumbs } from "./context";

describe("context", () => {
  it("isolates breadcrumbs per run and keeps the last 20", async () => {
    const seen = await runWithContext({}, async () => {
      for (let i = 0; i < 25; i++) breadcrumb("step", { i });
      return takeBreadcrumbs();
    });
    expect(seen).toHaveLength(BREADCRUMB_LIMIT);
    expect(seen[0]?.attrs).toEqual({ i: 5 });
    expect(seen[19]?.attrs).toEqual({ i: 24 });
    expect(takeBreadcrumbs().find((b) => b.scope === "step")).toBeUndefined();
  });
  it("assigns a requestId and accepts tenant/user via setContext", () => {
    runWithContext({ requestId: "req-1" }, () => {
      setContext({ tenant: "otc", userId: "u1" });
      expect(currentContext()).toMatchObject({ requestId: "req-1", tenant: "otc", userId: "u1" });
    });
    runWithContext({}, () => {
      expect(currentContext().requestId).toMatch(/^[0-9a-f-]{36}$/);
    });
  });
  it("falls back to a process-level buffer outside a run", () => {
    breadcrumb("proc", { x: 1 });
    expect(takeBreadcrumbs().some((b) => b.scope === "proc")).toBe(true);
  });
  it("scrubs breadcrumb attrs", () => {
    runWithContext({}, () => {
      breadcrumb("ai.ask", { token: "abc", model: "m" });
      expect(takeBreadcrumbs()[0]?.attrs).toEqual({ token: "[redacted]", model: "m" });
    });
  });
  it("setContext outside a run is a no-op and never stamps the process context", () => {
    setContext({ tenant: "leak", userId: "leak" });
    expect(currentContext().tenant).toBeUndefined();
    expect(currentContext().userId).toBeUndefined();
    runWithContext({}, () => {
      expect(currentContext().tenant).toBeUndefined();
    });
  });
});
