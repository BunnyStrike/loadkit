// @vitest-environment node
// The runner's summary is checked against rig-api's real schema, not a copy of it: when either side's limits move, this fails.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildRunSummary } from './report';
import type { SuiteRun } from './main';
import type { CheckResult } from './results';

type Parse = { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } };
async function schema(): Promise<{ safeParse(v: unknown): Parse }> {
  const path = fileURLToPath(new URL('../../../rig-api/src/loadkit/device-suite.ts', import.meta.url));
  return ((await import(/* @vite-ignore */ path)) as { runSummarySchema: { safeParse(v: unknown): Parse } }).runSummarySchema;
}

const meta = { runId: 'run-1', version: '0.1.58', gitSha: 'a'.repeat(40), appImageSha256: 'b'.repeat(64) };
const result = (id: string, status: CheckResult['status'], extra: Partial<CheckResult> = {}): CheckResult => ({ id, scenario: id.split('.')[0]!, status, detail: `${id} detail`, ...extra });
const run = (over: Partial<SuiteRun> = {}): SuiteRun => ({
  runId: 'r', startedAt: Date.UTC(2026, 9, 28, 12), finishedAt: Date.UTC(2026, 9, 28, 12, 11), device: 'steammachine-ts',
  appImage: null, results: [], blocking: [], runnerError: null, cleanup: { ok: true, steps: [{ name: 'stop-processes', ok: true }] }, exitCode: 0, ...over,
});
const errors = (p: Parse) => p.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];

describe('a summary the runner builds is accepted by rig-api', () => {
  it('a passing run', async () => {
    const s = buildRunSummary(run({ results: [result('handoff.launch', 'pass', { timings: { handbackMs: 120 } }), result('feel.vsSteam', 'skipped')] }), meta);
    const parsed = (await schema()).safeParse(s);
    expect(errors(parsed)).toEqual([]);
  });

  it('a failing run with long evidence, a long override, an error text for a sha and a non-finite timing', async () => {
    const evidence = [...Array.from({ length: 120 }, (_, i) => `channel ${i} ${'e'.repeat(300 + i * 10)}`), '/runs/a/shot.png'];
    const failing = result('crash.killGame', 'fail', { evidence, detail: 'd'.repeat(120_000), timings: { handbackMs: NaN, relaunchHandbackMs: 90 } });
    const s = buildRunSummary(
      run({ override: 'known hardware quirk. '.repeat(200), results: [failing, result('feel.rapid', 'flaky')], blocking: ['crash.killGame'], skippedModelsReason: 'no fake pad Steam accepts: '.repeat(120) }),
      { ...meta, gitSha: `unknown (${'git: not a repository '.repeat(8)})` },
    );
    const parsed = (await schema()).safeParse(s);
    expect(errors(parsed)).toEqual([]);
    expect(s.gitSha).toBe('unknown');
  });

  it('a run that stopped early, with its runner error', async () => {
    const s = buildRunSummary(run({ runnerError: 'x'.repeat(200_000), cleanup: { ok: false, steps: [{ name: 'restore-app-link', ok: false, error: 'e'.repeat(20_000) }] } }), meta);
    expect(errors((await schema()).safeParse(s))).toEqual([]);
  });

  it('the schema really does refuse what the clamps are for (so this test can fail)', async () => {
    const s = buildRunSummary(run({ results: [result('a', 'fail', { evidence: ['x'.repeat(1001)] })], blocking: ['a'] }), meta);
    s.results[0]!.evidence = ['x'.repeat(1001)];
    expect(errors((await schema()).safeParse(s)).join(' ')).toMatch(/evidence/);
  });
});
