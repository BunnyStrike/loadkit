import { describe, expect, it } from "vitest";
import { fingerprint, normaliseMessage, topFrame } from "./fingerprint";
import { scrubText } from "./scrub";

describe("normaliseMessage", () => {
  it("collapses numbers, ids, urls, quoted strings, case and whitespace", () => {
    expect(normaliseMessage("Story 812 failed")).toBe("story # failed");
    expect(normaliseMessage("story 813  FAILED")).toBe("story # failed");
    expect(normaliseMessage("user 4f9d2a1e-1b2c-4d5e-8f90-abcdef123456 gone")).toBe("user <id> gone");
    expect(normaliseMessage("fetch https://x.io/a?b=1 -> 500")).toBe("fetch <url> -> #");
    expect(normaliseMessage('missing field "alt"')).toBe('missing field ""');
    expect(normaliseMessage("sha deadbeefcafe1234")).toBe("sha <hex>");
  });
});

describe("topFrame", () => {
  const stack = [
    "Error: boom",
    "    at parse (/repo/node_modules/foo/index.js:10:5)",
    "    at pickRecommendations (/repo/apps/revealed-news/lib/products/recommend.ts:66:11)",
    "    at run (/repo/apps/revealed-news/app/recommend/route.ts:9:3)",
  ].join("\n");
  it("returns the first frame inside the app, without line numbers", () => {
    expect(topFrame(stack, "revealed-news")).toBe("apps/revealed-news/lib/products/recommend.ts pickRecommendations");
  });
  it("accepts a packages/ frame and empty when nothing matches", () => {
    expect(topFrame("Error\n    at x (/repo/packages/newsdesk/src/ask.ts:1:1)", "nope")).toBe("packages/newsdesk/src/ask.ts x");
    expect(topFrame(undefined, "a")).toBe("");
    expect(topFrame("Error\n    at y (/repo/node_modules/z.js:1:1)", "a")).toBe("");
  });
  it("keeps the function name on async frames", () => {
    expect(topFrame("Error\n    at async pickRecommendations (/repo/apps/x/a.ts:1:1)", "x")).toBe("apps/x/a.ts pickRecommendations");
    expect(topFrame("Error\n    at async one (/repo/apps/x/a.ts:1:1)", "x")).not.toBe(topFrame("Error\n    at async two (/repo/apps/x/a.ts:2:2)", "x"));
  });
});

describe("fingerprint", () => {
  it("is stable across ids and line numbers, distinct across scopes", () => {
    const a = fingerprint({ app: "x", scope: "s", message: "story 1 failed", error: { stack: "Error\n    at f (/repo/apps/x/a.ts:1:1)" } });
    const b = fingerprint({ app: "x", scope: "s", message: "story 2 failed", error: { stack: "Error\n    at f (/repo/apps/x/a.ts:99:9)" } });
    const c = fingerprint({ app: "x", scope: "other", message: "story 1 failed" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("scrubbing a stack does not move the fingerprint", () => {
  const frameLine = "    at f (/repo/apps/x/a.ts:1:1)";
  it("leaves a frame line byte-for-byte identical", () => {
    expect(scrubText(frameLine)).toBe(frameLine);
  });
  it("keeps topFrame and fingerprint identical after the stack goes through scrubText", () => {
    const stack = ["Error: key sk_live_abcdefghijklmnop for a@b.co", frameLine, "    at g (/repo/packages/log/src/b.ts:2:2)"].join("\n");
    const scrubbed = scrubText(stack);
    expect(scrubbed).not.toContain("sk_live");
    expect(scrubbed).not.toContain("a@b.co");
    expect(topFrame(scrubbed, "x")).toBe(topFrame(stack, "x"));
    expect(topFrame(scrubbed, "x")).toBe("apps/x/a.ts f");
    expect(fingerprint({ app: "x", scope: "s", message: "m", error: { stack: scrubbed } })).toBe(
      fingerprint({ app: "x", scope: "s", message: "m", error: { stack } }),
    );
  });
});
