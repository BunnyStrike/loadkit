// @vitest-environment node
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildRunSummary, reportDir, writeReport, type RunSummary } from './report';
import type { CheckResult } from './results';
import type { SuiteRun } from './main';

const result = (id: string, status: CheckResult['status'], extra: Partial<CheckResult> = {}): CheckResult => ({
  id,
  scenario: 'S',
  status,
  detail: `${id} detail`,
  ...extra,
});

const summary = (over: Partial<RunSummary> = {}): RunSummary => ({
  runId: '0b1f2c3d-0000-4000-8000-000000000001',
  version: '0.1.58',
  gitSha: 'abc123',
  appImageSha256: 'a'.repeat(64),
  device: 'steammachine-ts',
  startedAt: '2026-10-28T12:00:00.000Z',
  endedAt: '2026-10-28T12:11:00.000Z',
  outcome: 'fail',
  blocking: ['crash.killGame'],
  overrideReason: null,
  cleanup: { ok: true, steps: [{ name: 'restore link', ok: true }] },
  results: [
    result('models.twoPads', 'pass'),
    result('feel.repeat', 'flaky'),
    result('crash.killGame', 'fail'),
    result('crash.replug', 'known-fail'),
    result('feel.rapid', 'fixed'),
  ],
  latency: null,
  skippedModelsReason: null,
  ...over,
});

const tmp = () => mkdtempSync(join(tmpdir(), 'device-suite-report-'));

it('blocking failures render first', async () => {
  const { html } = await writeReport(join(tmp(), 'r'), summary());
  const text = readFileSync(html, 'utf8');
  const at = (id: string) => text.indexOf(`data-check="${id}"`);
  expect(at('crash.killGame')).toBeGreaterThan(-1);
  expect(at('crash.killGame')).toBeLessThan(at('feel.repeat'));
  expect(at('feel.repeat')).toBeLessThan(at('crash.replug'));
  expect(at('crash.replug')).toBeLessThan(at('feel.rapid'));
  expect(at('feel.rapid')).toBeLessThan(at('models.twoPads'));
});

it('a failed cleanup is shown at the top', async () => {
  const run = summary({ cleanup: { ok: false, steps: [{ name: 'restore link', ok: false, error: 'ssh went away' }] } });
  const text = readFileSync((await writeReport(join(tmp(), 'r'), run)).html, 'utf8');
  const banner = text.indexOf('CLEANUP FAILED');
  expect(banner).toBeGreaterThan(-1);
  expect(banner).toBeLessThan(text.indexOf('data-check="crash.killGame"'));
  expect(text).toContain('ssh went away');
});

it('json round-trips RunSummary', async () => {
  const run = summary({
    overrideReason: 'known hardware quirk',
    latency: { loadkit: { n: 30, mean: 20, median: 19, p95: 25 }, steam: { n: 30, mean: 18, median: 18, p95: 22 } },
    skippedModelsReason: 'only one pad attached',
  });
  const { json } = await writeReport(join(tmp(), 'r'), run);
  expect(JSON.parse(readFileSync(json, 'utf8'))).toEqual(run);
});

it('inlines image evidence as data URIs, shows text evidence escaped, and keeps image bytes out of the json', async () => {
  const dir = tmp();
  const png = join(dir, 'shot.png');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  writeFileSync(png, bytes);
  const run = summary({
    results: [result('crash.killGame', 'fail', { evidence: [png, 'focus: <script>alert(1)</script>', join(dir, 'gone.png')] })],
  });
  const out = await writeReport(join(dir, 'r'), run);
  const text = readFileSync(out.html, 'utf8');
  expect(text).toContain(`data:image/png;base64,${bytes.toString('base64')}`);
  expect(text).toContain('focus: &lt;script&gt;alert(1)&lt;/script&gt;');
  expect(text).not.toContain('<script');
  expect(text).toContain('gone.png');
  expect(readFileSync(out.json, 'utf8')).not.toContain(bytes.toString('base64'));
  expect(text).not.toMatch(/(src|href)="https?:/);
});

it('shows the override reason, latency and the skipped-models reason', async () => {
  const run = summary({
    overrideReason: 'ship it anyway',
    latency: { loadkit: { n: 30, mean: 20.5, median: 19, p95: 25 }, steam: { n: 30, mean: 18, median: 18, p95: 22 } },
    skippedModelsReason: 'only one pad attached',
  });
  const text = readFileSync((await writeReport(join(tmp(), 'r'), run)).html, 'utf8');
  for (const s of ['ship it anyway', '20.5', 'only one pad attached']) expect(text).toContain(s);
});

it('reportDir names the folder version-sha12-UTC timestamp', () => {
  expect(reportDir('/out', summary())).toBe('/out/0.1.58-aaaaaaaaaaaa-20261028T120000');
});

const suiteRun = (over: Partial<SuiteRun> = {}): SuiteRun => ({
  runId: '2026-10-28T12-00-00Z',
  startedAt: Date.UTC(2026, 9, 28, 12, 0, 0),
  finishedAt: Date.UTC(2026, 9, 28, 12, 11, 0),
  device: 'steammachine-ts',
  appImage: { path: '/x/Loadkit.AppImage', installedPath: '/home/deck/Applications/x', sha256: 'b'.repeat(64) },
  results: [result('a', 'pass'), result('crash.killGame', 'fail')],
  blocking: ['crash.killGame'],
  runnerError: null,
  cleanup: { ok: true, steps: [] },
  exitCode: 1,
  ...over,
});
const meta = { runId: 'uuid-1', version: '0.1.58', gitSha: 'abc', appImageSha256: 'c'.repeat(64) };

it('buildRunSummary: a blocking failure is outcome fail with ISO times', () => {
  const s = buildRunSummary(suiteRun(), meta);
  expect(s).toMatchObject({
    runId: 'uuid-1',
    startedAt: '2026-10-28T12:00:00.000Z',
    endedAt: '2026-10-28T12:11:00.000Z',
    outcome: 'fail',
    blocking: ['crash.killGame'],
    overrideReason: null,
    latency: null,
    skippedModelsReason: null,
  });
});

it('buildRunSummary: an override is recorded only when the run is otherwise sound', () => {
  expect(buildRunSummary(suiteRun({ override: 'because' }), meta).overrideReason).toBe('because');
  expect(buildRunSummary(suiteRun({ override: 'because', cleanup: { ok: false, steps: [] } }), meta).overrideReason).toBeNull();
  expect(buildRunSummary(suiteRun({ override: 'because', runnerError: 'boom' }), meta).overrideReason).toBeNull();
  expect(buildRunSummary(suiteRun({ override: 'because', results: [result('a', 'pass')], blocking: [] }), meta).overrideReason).toBeNull();
});

it('buildRunSummary: a runner error or failed cleanup is never a pass, and a runner error is a blocking check', () => {
  const clean = buildRunSummary(suiteRun({ results: [result('a', 'pass')], blocking: [] }), meta);
  expect(clean.outcome).toBe('pass');
  const errored = buildRunSummary(suiteRun({ results: [result('a', 'pass')], blocking: [], runnerError: 'channel never opened' }), meta);
  expect(errored.outcome).toBe('fail');
  expect(errored.blocking).toEqual(['suite.runner-error']);
  expect(errored.results.at(-1)).toMatchObject({ id: 'suite.runner-error', status: 'fail', detail: 'channel never opened' });
  const dirty = buildRunSummary(suiteRun({ results: [result('a', 'pass')], blocking: [], cleanup: { ok: false, steps: [] } }), meta);
  expect(dirty.outcome).toBe('fail');
});

it('buildRunSummary: the run\'s latency and skipped-models line reach the summary', () => {
  const latency = { loadkit: { n: 30, mean: 12, median: 12, p95: 14 }, steam: { n: 30, mean: 30, median: 30, p95: 33 } };
  const s = buildRunSummary(suiteRun({ latency, skippedModelsReason: 'no fake pad Steam accepts: ds4' }), meta);
  expect(s.latency).toEqual(latency);
  expect(s.skippedModelsReason).toBe('no fake pad Steam accepts: ds4');
  // An explicit extra still wins.
  expect(buildRunSummary(suiteRun({ latency }), meta, { latency: null }).latency).toBeNull();
});

it('buildRunSummary: a candidate that changed under the run is not overridable, like a runner error', () => {
  const changed = suiteRun({ override: 'because', results: [result('a', 'pass'), result('suite.candidate-unchanged', 'fail')], blocking: ['suite.candidate-unchanged'] });
  const s = buildRunSummary(changed, meta);
  expect(s.outcome).toBe('fail');
  expect(s.overrideReason).toBeNull();
  expect(s.blocking).toEqual(['suite.candidate-unchanged']);
  // Another failure beside it does not make the override apply either.
  const both = suiteRun({ override: 'because', results: [result('x', 'fail'), result('suite.candidate-unchanged', 'fail')], blocking: ['x', 'suite.candidate-unchanged'] });
  expect(buildRunSummary(both, meta).overrideReason).toBeNull();
});

it('buildRunSummary: partial is recorded only when ids are given', () => {
  expect(buildRunSummary(suiteRun(), meta, { partial: ['a'] }).partial).toEqual(['a']);
  expect(buildRunSummary(suiteRun(), meta)).not.toHaveProperty('partial');
});

// ---- what rig-api will take (apps/rig-api/src/loadkit/device-suite.ts) ----
const LONG = 'x'.repeat(5000);

it('buildRunSummary clamps what rig-api caps: evidence lines at 1000, the override reason at 2000, with a marker', () => {
  const run = suiteRun({
    override: 'r'.repeat(3000),
    results: [result('crash.killGame', 'fail', { evidence: [LONG, 'short'], detail: 'd'.repeat(150_000) })],
    blocking: ['crash.killGame'],
    skippedModelsReason: 's'.repeat(3000),
  });
  const s = buildRunSummary(run, meta);
  const evidence = s.results[0]!.evidence!;
  expect(evidence[0]).toHaveLength(1000);
  expect(evidence[0]!.endsWith('…[truncated]')).toBe(true);
  expect(evidence[1]).toBe('short');
  expect(s.overrideReason).toHaveLength(2000);
  expect(s.overrideReason!.endsWith('…[truncated]')).toBe(true);
  expect(s.results[0]!.detail).toHaveLength(100_000);
  expect(s.skippedModelsReason).toHaveLength(2000);
  // The run itself is untouched: only the summary is clamped.
  expect(run.results[0]!.evidence![0]).toHaveLength(5000);
});

it('buildRunSummary keeps at most 100 evidence lines, always the last one (the screenshot) and a note of how many were left out', () => {
  const evidence = [...Array.from({ length: 150 }, (_, i) => `line ${i}`), '/runs/shot.png'];
  const s = buildRunSummary(suiteRun({ results: [result('a', 'fail', { evidence })], blocking: ['a'] }), meta);
  const kept = s.results[0]!.evidence!;
  expect(kept).toHaveLength(100);
  expect(kept.at(-1)).toBe('/runs/shot.png');
  expect(kept[0]).toBe('line 0');
  expect(kept.some((l) => /52 more evidence lines/.test(l))).toBe(true);
});

it('buildRunSummary: gitSha is a 40-hex sha or "unknown", never an error text', () => {
  const sha = 'a'.repeat(40);
  expect(buildRunSummary(suiteRun(), { ...meta, gitSha: sha }).gitSha).toBe(sha);
  expect(buildRunSummary(suiteRun(), { ...meta, gitSha: `unknown (${'git went away '.repeat(10)})` }).gitSha).toBe('unknown');
  expect(buildRunSummary(suiteRun(), { ...meta, gitSha: 'abc123' }).gitSha).toBe('unknown');
});

it('buildRunSummary drops a timing that is not a finite number (JSON would turn it into null, which rig-api refuses)', () => {
  const s = buildRunSummary(suiteRun({ results: [result('feel.repeat', 'pass', { timings: { initialDelayMs: NaN, repeatMs: 120, bad: Infinity } })] }), meta);
  expect(s.results[0]!.timings).toEqual({ repeatMs: 120 });
});
