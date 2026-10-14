// Content health vocabularies shared by rig-api, rig-monitor, the desktop and the admin
// (docs/superpowers/specs/2026-10-14-content-health-design.md). Keep in sync with the CHECK
// constraints in apps/rig-api/migrations/0038_content_checks.sql.
import { z } from "zod";

export const SUBJECT_KINDS = ["game", "recipe", "artifact", "release"] as const;
export const CHECK_NAMES = ["release-verifies", "origin-hash", "hosted-hash", "apply", "revert", "download", "launch", "device-test", "note"] as const;
export const OUTCOMES = ["pass", "fail", "warn"] as const;
export const SOURCES = ["automated", "session", "operator", "user"] as const;
export const ERROR_CODES = ["hash-mismatch", "size-mismatch", "http-404", "http-error", "not-https", "qualification-failed", "stale-policy", "write-failed", "verify-failed", "other"] as const;
export const CONTEXT_KEYS = ["appVersion", "platform", "deviceClass", "store", "gameBuild", "executableSha256", "runner", "runnerVersion"] as const;

export type SubjectKind = (typeof SUBJECT_KINDS)[number];
export type CheckName = (typeof CHECK_NAMES)[number];
export type Outcome = (typeof OUTCOMES)[number];
export type CheckSource = (typeof SOURCES)[number];
export type ErrorCode = (typeof ERROR_CODES)[number];
export type ContextKey = (typeof CONTEXT_KEYS)[number];

export const MAX_CONTEXT_BYTES = 1024;
export const MAX_DETAIL_CHARS = 1024;

export const contentCheckInputSchema = z
  .object({
    subjectKind: z.enum(SUBJECT_KINDS),
    subjectId: z.string().min(1).max(64),
    releaseVersion: z.number().int().nullish(),
    checkName: z.enum(CHECK_NAMES),
    outcome: z.enum(OUTCOMES),
    errorCode: z.enum(ERROR_CODES).nullish(),
    detail: z.string().max(MAX_DETAIL_CHARS).nullish(),
    context: z.partialRecord(z.enum(CONTEXT_KEYS), z.string()).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.context && new TextEncoder().encode(JSON.stringify(v.context)).length > MAX_CONTEXT_BYTES) {
      ctx.addIssue({ code: "custom", path: ["context"], message: `context exceeds ${MAX_CONTEXT_BYTES} bytes` });
    }
  });
export type ContentCheckInput = z.infer<typeof contentCheckInputSchema>;

/** Maps a free-text engine failure reason onto the coarse error-code vocabulary. */
export function outcomeErrorCode(reason: string): ErrorCode {
  if (/sha256 mismatch|hash/i.test(reason)) return "hash-mismatch";
  if (/size mismatch/i.test(reason)) return "size-mismatch";
  if (/\(404\)/.test(reason)) return "http-404";
  if (/must be https|non-https/i.test(reason)) return "not-https";
  if (/qualified|tested build|runner/i.test(reason)) return "qualification-failed";
  if (/check for recipe updates|policy/i.test(reason)) return "stale-policy";
  if (/ENOSPC|EACCES|EPERM|write/i.test(reason)) return "write-failed";
  if (/verif/i.test(reason)) return "verify-failed";
  if (/download failed|HTTP/i.test(reason)) return "http-error";
  return "other";
}
