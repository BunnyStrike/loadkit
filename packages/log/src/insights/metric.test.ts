import { describe, expect, it } from "vitest";
import { metric } from "./metric";

describe("metric", () => {
  it("defaults kind to count", () => {
    expect(metric("orders", "Orders", 12)).toEqual({ key: "orders", label: "Orders", value: 12, kind: "count" });
  });
  it("carries delta, kind and currency", () => {
    expect(metric("revenue", "Revenue", 3400, { kind: "currency", currency: "usd" })).toEqual({
      key: "revenue", label: "Revenue", value: 3400, kind: "currency", currency: "usd",
    });
    expect(metric("users", "Users", 40, { deltaInWindow: 5 })).toEqual({
      key: "users", label: "Users", value: 40, kind: "count", deltaInWindow: 5,
    });
  });
});
