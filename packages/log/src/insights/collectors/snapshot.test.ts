import { describe, expect, it, vi } from "vitest";
import { fetchSnapshot } from "./snapshot";

const good = {
  app: "half-dead-co",
  generatedAt: "2026-07-01T00:00:00.000Z",
  business: { window: "30d", metrics: [], orders: { total: 1, windowCount: 1, revenueCents: 100, currency: "usd" } },
};

describe("fetchSnapshot", () => {
  it("returns ok with the parsed snapshot on 200", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => good }) as unknown as Response);
    const res = await fetchSnapshot({ url: "https://x/api/insights", token: "t", fetchImpl });
    expect(res).toEqual({ ok: true, snapshot: good });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://x/api/insights",
      expect.objectContaining({ headers: { Authorization: "Bearer t" } }),
    );
  });

  it("returns not-ok on a non-200 response", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }) as unknown as Response);
    const res = await fetchSnapshot({ url: "u", token: "t", fetchImpl });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("401");
  });

  it("returns not-ok when the body fails the shape guard", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ nope: 1 }) }) as unknown as Response);
    const res = await fetchSnapshot({ url: "u", token: "t", fetchImpl });
    expect(res.ok).toBe(false);
  });

  it("returns not-ok (never throws) when fetch rejects", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    const res = await fetchSnapshot({ url: "u", token: "t", fetchImpl });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("ECONNREFUSED");
  });

  it("returns not-ok with populated error when fetch throws a non-Error", async () => {
    const fetchImpl = vi.fn(async () => { throw "bare string error"; });
    const res = await fetchSnapshot({ url: "u", token: "t", fetchImpl });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("bare string error");
  });
});
