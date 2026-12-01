// Snapshot of the hosted API's device-suite run summary schema (closed source, src/loadkit/device-suite.ts).
// The runner's report is checked against this copy. Refresh it when the server's schema changes:
// the hosted repo should run a check that fails when the two drift.
import { z } from 'zod/v4';

// ---- the run summary --------------------------------------------------------------------------
// Mirrors RunSummary (apps/loadkit-desktop/device-suite/runner/report.ts); rig-api cannot import it.
const SHA256_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9._-]{1,100}$/;
const DEVICE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const text = (max: number) => z.string().max(max);

const stats = z.object({
  n: z.number(),
  mean: z.number(),
  median: z.number(),
  p95: z.number(),
});
const checkResult = z.object({
  // The runner's own check ids, including the synthetic 'suite.runner-error'.
  id: z.string().min(1).max(200),
  scenario: text(200),
  model: text(200).optional(),
  status: z.enum(['pass', 'fail', 'flaky', 'known-fail', 'fixed', 'skipped']),
  detail: text(100_000),
  evidence: z.array(text(1000)).max(100).optional(),
  timings: z.record(z.string().max(200), z.number()).optional(),
});
export const runSummarySchema = z.object({
  runId: z.string().regex(ID_RE),
  version: z.string().min(1).max(64),
  gitSha: z.string().min(1).max(64),
  appImageSha256: z.string().regex(SHA256_RE),
  device: z.string().regex(DEVICE_RE),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  outcome: z.enum(['pass', 'fail']),
  blocking: z.array(z.string().min(1).max(200)).max(5000),
  overrideReason: text(2000).nullable().optional(),
  cleanup: z.object({
    ok: z.boolean(),
    steps: z
      .array(z.object({ name: text(200), ok: z.boolean(), error: text(10_000).optional() }))
      .max(500),
  }),
  results: z.array(checkResult).max(5000),
  latency: z.object({ loadkit: stats, steam: stats }).nullable().optional(),
  skippedModelsReason: text(2000).nullable().optional(),
  partial: z.array(text(200)).optional(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;
