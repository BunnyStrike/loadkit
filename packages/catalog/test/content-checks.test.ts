import { describe, expect, it } from "vitest";
import { contentCheckInputSchema, outcomeErrorCode } from "../src/content-checks";

const valid = {
  subjectKind: "recipe",
  subjectId: "abc-123",
  releaseVersion: 3,
  checkName: "origin-hash",
  outcome: "fail",
  errorCode: "hash-mismatch",
  detail: "sha256 differs",
  context: { appVersion: "0.1.53", platform: "darwin" },
};

describe("contentCheckInputSchema", () => {
  it("accepts a full valid input and a minimal one", () => {
    expect(contentCheckInputSchema.safeParse(valid).success).toBe(true);
    expect(contentCheckInputSchema.safeParse({ subjectKind: "game", subjectId: "g", checkName: "launch", outcome: "pass" }).success).toBe(true);
  });
  it("rejects unknown keys, enums and context keys", () => {
    expect(contentCheckInputSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(contentCheckInputSchema.safeParse({ ...valid, subjectKind: "nope" }).success).toBe(false);
    expect(contentCheckInputSchema.safeParse({ ...valid, checkName: "nope" }).success).toBe(false);
    expect(contentCheckInputSchema.safeParse({ ...valid, outcome: "nope" }).success).toBe(false);
    expect(contentCheckInputSchema.safeParse({ ...valid, errorCode: "nope" }).success).toBe(false);
    expect(contentCheckInputSchema.safeParse({ ...valid, context: { hostname: "x" } }).success).toBe(false);
  });
  it("rejects oversized context and detail", () => {
    expect(contentCheckInputSchema.safeParse({ ...valid, context: { appVersion: "x".repeat(1100) } }).success).toBe(false);
    expect(contentCheckInputSchema.safeParse({ ...valid, detail: "x".repeat(1025) }).success).toBe(false);
    expect(contentCheckInputSchema.safeParse({ ...valid, detail: "x".repeat(1024) }).success).toBe(true);
  });
});

describe("outcomeErrorCode", () => {
  it.each([
    ["sha256 mismatch for file", "hash-mismatch"],
    ["bad hash", "hash-mismatch"],
    ["size mismatch: 1 vs 2", "size-mismatch"],
    ["download failed (404)", "http-404"],
    ["url must be https", "not-https"],
    ["non-https origin", "not-https"],
    ["build not qualified", "qualification-failed"],
    ["not a tested build", "qualification-failed"],
    ["runner missing", "qualification-failed"],
    ["check for recipe updates", "stale-policy"],
    ["blocked by policy", "stale-policy"],
    ["ENOSPC", "write-failed"],
    ["EACCES", "write-failed"],
    ["EPERM", "write-failed"],
    ["could not write file", "write-failed"],
    ["verification failed", "verify-failed"],
    ["download failed", "http-error"],
    ["HTTP 500", "http-error"],
    ["something odd", "other"],
  ] as const)("%s -> %s", (reason, code) => {
    expect(outcomeErrorCode(reason)).toBe(code);
  });
});
