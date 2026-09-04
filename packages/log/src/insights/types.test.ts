import { describe, expect, it } from "vitest";
import { isInsightsSnapshot } from "./types";

const valid = {
  app: "half-dead-co",
  generatedAt: "2026-07-01T00:00:00.000Z",
  business: {
    window: "30d",
    metrics: [],
  },
};

describe("isInsightsSnapshot", () => {
  it("accepts a well-formed snapshot", () => {
    expect(isInsightsSnapshot(valid)).toBe(true);
  });

  it("accepts a snapshot with metrics", () => {
    const withMetrics = { ...valid, business: { window: "30d", metrics: [{ key: "revenue", value: 100 }] } };
    expect(isInsightsSnapshot(withMetrics)).toBe(true);
  });

  it("rejects a missing app field", () => {
    expect(isInsightsSnapshot({ ...valid, app: undefined })).toBe(false);
  });

  it("rejects a missing business.window", () => {
    expect(isInsightsSnapshot({ ...valid, business: { metrics: [] } })).toBe(false);
  });

  it("rejects a non-object", () => {
    expect(isInsightsSnapshot(null)).toBe(false);
    expect(isInsightsSnapshot("nope")).toBe(false);
  });

  it("requires business.metrics to be an array", () => {
    const base = { app: "a", generatedAt: "z", business: { window: "30d", metrics: [] } };
    expect(isInsightsSnapshot(base)).toBe(true);
    expect(isInsightsSnapshot({ ...base, business: { window: "30d" } })).toBe(false);
    expect(isInsightsSnapshot({ ...base, business: { window: "30d", metrics: "no" } })).toBe(false);
  });
});
