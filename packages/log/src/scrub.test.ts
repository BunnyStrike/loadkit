import { describe, expect, it } from "vitest";
import { REDACTED, scrubAttrs, scrubText } from "./scrub";

describe("scrubAttrs", () => {
  it("redacts by key at any depth, case-insensitively", () => {
    const out = scrubAttrs({ Authorization: "Bearer x", nested: { apiKey: "k", api_key: "k2", Email: "a@b.co" }, ok: 1 });
    expect(out).toEqual({ Authorization: REDACTED, nested: { apiKey: REDACTED, api_key: REDACTED, Email: REDACTED }, ok: 1 });
  });
  it("redacts values shaped like secrets even under innocent keys", () => {
    const out = scrubAttrs({
      a: "person@example.com",
      b: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      c: "sk_live_4eC39HqLyjWDarjtT1zdp7dc",
      d: "whsec_abcdefghijklmnop",
      e: "Bearer abc.def",
      f: "cfat_abcdefghijklmnop",
      g: "re_abcdefghijklmnop",
      h: "plain value",
    });
    expect(out).toEqual({ a: REDACTED, b: REDACTED, c: REDACTED, d: REDACTED, e: REDACTED, f: REDACTED, g: REDACTED, h: "plain value" });
  });
  it("caps depth, arrays and strings", () => {
    const deep = { l1: { l2: { l3: { l4: { l5: { l6: { l7: { l8: "x" } } } } } } } };
    const out = scrubAttrs({ deep, arr: Array.from({ length: 60 }, (_, i) => i), s: "x".repeat(3000) }) as any;
    expect(out.deep.l1.l2.l3.l4.l5).toBe("[depth]");
    expect(out.arr).toHaveLength(50);
    expect(out.s.endsWith("…[truncated]")).toBe(true);
    expect(out.s.length).toBeLessThan(2100);
  });
  it("caps the whole attrs at 8 KB", () => {
    const big: Record<string, string> = {};
    for (let i = 0; i < 40; i++) big[`k${i}`] = "y".repeat(400);
    const out = scrubAttrs(big) as any;
    expect(out._truncated).toBe(true);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(8300);
  });
  it("returns undefined for non-objects", () => {
    expect(scrubAttrs(undefined)).toBeUndefined();
    expect(scrubAttrs("nope")).toBeUndefined();
  });
});

describe("scrubText", () => {
  it("redacts secrets embedded in prose", () => {
    expect(scrubText("mail a@b.co failed with sk_test_1234567890 and Bearer abc")).toBe(
      `mail ${REDACTED} failed with ${REDACTED} and ${REDACTED}`,
    );
  });
  it("leaves plain text alone", () => {
    expect(scrubText("story 812 failed")).toBe("story 812 failed");
  });
});
