import { describe, expect, it } from "vitest";
import { createInsightsHandler } from "./handler";
import type { BusinessMetrics } from "./types";

const metrics: BusinessMetrics = {
  window: "30d",
  metrics: [],
};
const provider = async () => metrics;
const req = (token?: string) =>
  new Request("https://x/api/insights", token ? { headers: { authorization: `Bearer ${token}` } } : undefined);

describe("createInsightsHandler", () => {
  it("returns 200 with a snapshot when the token matches", async () => {
    const handler = createInsightsHandler({ app: "half-dead-co", token: "sekret", provider });
    const res = await handler(req("sekret"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.app).toBe("half-dead-co");
    expect(body.business).toEqual(metrics);
    expect(typeof body.generatedAt).toBe("string");
  });

  it("returns 401 when the token is wrong", async () => {
    const handler = createInsightsHandler({ app: "a", token: "sekret", provider });
    expect((await handler(req("nope"))).status).toBe(401);
  });

  it("returns 401 when the header is missing", async () => {
    const handler = createInsightsHandler({ app: "a", token: "sekret", provider });
    expect((await handler(req())).status).toBe(401);
  });

  it("returns 503 when the token is not configured", async () => {
    const handler = createInsightsHandler({ app: "a", token: undefined, provider });
    expect((await handler(req("anything"))).status).toBe(503);
  });

  it("returns 500 when the provider throws", async () => {
    const handler = createInsightsHandler({
      app: "a",
      token: "sekret",
      provider: async () => { throw new Error("db down"); },
    });
    const res = await handler(req("sekret"));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBeTruthy();
  });

  it("returns 500 with a populated error when the provider throws a non-Error", async () => {
    const handler = createInsightsHandler({
      app: "a",
      token: "sekret",
      provider: async () => { throw "db down"; },
    });
    const res = await handler(req("sekret"));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("db down");
  });
});
