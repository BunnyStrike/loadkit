// Writes one run's report: the JSON that is uploaded to rig-api, and a single self-contained HTML
// page to read. Images are inlined as data URIs in the HTML only; the JSON keeps file paths.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { SuiteRun } from './main';
import type { Stats } from './measure';
import { CANDIDATE_UNCHANGED_CHECK, type CheckResult, type CheckStatus } from './results';

/** What is stored in rig-api and read by the release gate. */
export interface RunSummary {
  /** A UUID, unique per run; rig-api answers a repeat with 409. */
  runId: string;
  version: string;
  gitSha: string;
  /** Of the candidate AppImage, 64 hex characters: the release gate looks runs up by it. */
  appImageSha256: string;
  device: string;
  /** ISO-8601 UTC. */
  startedAt: string;
  endedAt: string;
  outcome: 'pass' | 'fail';
  blocking: string[];
  /** Why a failing run may still release; null when none was given or it did not apply. */
  overrideReason: string | null;
  cleanup: { ok: boolean; steps: { name: string; ok: boolean; error?: string }[] };
  results: CheckResult[];
  latency: { loadkit: Stats; steam: Stats } | null;
  skippedModelsReason: string | null;
  /** The `--only` ids when only some scenarios ran; absent for a full run. A partial run is never uploaded. */
  partial?: string[];
}

export interface RunMeta {
  runId: string;
  version: string;
  gitSha: string;
  appImageSha256: string;
}

/** The check a run that stopped early gets, so it blocks and shows up like any other failure. */
export const RUNNER_ERROR_CHECK = 'suite.runner-error';

/**
 * rig-api's limits on a summary (apps/rig-api/src/loadkit/device-suite.ts `runSummarySchema`). report-schema.test.ts parses
 * summaries with the real schema, so a limit that moves fails there.
 */
export const LIMITS = {
  runId: 100, version: 64, device: 64, gitSha: 64, id: 200, scenario: 200, model: 200, timingKey: 200, detail: 100_000,
  evidenceLine: 1000, evidenceLines: 100, overrideReason: 2000, skippedModelsReason: 2000, stepName: 200, stepError: 10_000, steps: 500,
  partialEntry: 200, results: 5000, blocking: 5000,
} as const;
const TRUNCATED = '…[truncated]';

/** At most `max` characters, ending in a marker when something was cut. */
export function clampText(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - TRUNCATED.length) + TRUNCATED;
}

/** A full 40-hex commit, else `unknown`: an error text or a short sha would never match the build record's. */
const commitOrUnknown = (sha: string): string => (/^[0-9a-f]{40}$/.test(sha) ? sha : 'unknown');

/** The last line is kept (it is the screenshot), and a line says how many were left out. */
function clampEvidence(lines: string[]): string[] {
  const clamped = lines.map((l) => clampText(l, LIMITS.evidenceLine));
  if (clamped.length <= LIMITS.evidenceLines) return clamped;
  const keep = LIMITS.evidenceLines - 2;
  return [...clamped.slice(0, keep), `… ${clamped.length - keep - 1} more evidence lines left out`, clamped[clamped.length - 1]!];
}

function clampResult(r: CheckResult): CheckResult {
  const timings = r.timings && Object.fromEntries(Object.entries(r.timings).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => [clampText(k, LIMITS.timingKey), v]));
  return {
    ...r,
    id: clampText(r.id, LIMITS.id),
    scenario: clampText(r.scenario, LIMITS.scenario),
    detail: clampText(r.detail, LIMITS.detail),
    ...(r.model !== undefined ? { model: clampText(r.model, LIMITS.model) } : {}),
    ...(r.evidence ? { evidence: clampEvidence(r.evidence) } : {}),
    ...(timings ? { timings } : {}),
  };
}

/**
 * A run passes only if nothing blocks, it ran to the end and the device was put back. An override
 * (which only turns blocking failures into exit 0) is kept only for a run that is otherwise sound:
 * it must not excuse a runner error or a device left changed.
 */
export function buildRunSummary(run: SuiteRun, meta: RunMeta, extra: { latency?: RunSummary['latency']; skippedModelsReason?: string | null; partial?: string[] } = {}): RunSummary {
  const results = [...run.results];
  const blocking = [...run.blocking];
  if (run.runnerError !== null) {
    results.push({ id: RUNNER_ERROR_CHECK, scenario: 'suite', status: 'fail', detail: run.runnerError });
    blocking.push(RUNNER_ERROR_CHECK);
  }
  const outcome = blocking.length === 0 && run.cleanup.ok ? 'pass' : 'fail';
  // A candidate that changed during the run is as unsound as a runner error: nothing that ran can be trusted.
  const overridable = outcome === 'fail' && run.runnerError === null && run.cleanup.ok && !blocking.includes(CANDIDATE_UNCHANGED_CHECK);
  return {
    ...meta,
    version: clampText(meta.version, LIMITS.version),
    gitSha: commitOrUnknown(meta.gitSha),
    device: run.device,
    startedAt: new Date(run.startedAt).toISOString(),
    endedAt: new Date(run.finishedAt).toISOString(),
    outcome,
    blocking: blocking.map((id) => clampText(id, LIMITS.id)),
    overrideReason: overridable && run.override ? clampText(run.override, LIMITS.overrideReason) : null,
    cleanup: {
      ok: run.cleanup.ok,
      steps: run.cleanup.steps.slice(0, LIMITS.steps).map((s) => ({
        ...s,
        name: clampText(s.name, LIMITS.stepName),
        ...(s.error !== undefined ? { error: clampText(s.error, LIMITS.stepError) } : {}),
      })),
    },
    results: results.map(clampResult),
    latency: extra.latency !== undefined ? extra.latency : run.latency ?? null,
    skippedModelsReason: clampMaybe(extra.skippedModelsReason !== undefined ? extra.skippedModelsReason : run.skippedModelsReason ?? null),
    ...(extra.partial ? { partial: extra.partial.map((p) => clampText(p, LIMITS.partialEntry)) } : {}),
  };
}

const clampMaybe = (text: string | null): string | null => (text === null ? null : clampText(text, LIMITS.skippedModelsReason));

/** `<root>/<version>-<sha12>-<UTC yyyymmddThhmmss>`. */
export function reportDir(root: string, run: RunSummary): string {
  const stamp = new Date(run.startedAt).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
  return join(root, `${run.version}-${run.appImageSha256.slice(0, 12)}-${stamp}`);
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** An image path becomes an inline picture; anything else (or an image that is gone) is shown as text. */
async function renderEvidence(entry: string): Promise<string> {
  const type = IMAGE_TYPES[extname(entry).toLowerCase()];
  if (!type) return `<pre>${esc(entry)}</pre>`;
  try {
    const bytes = await readFile(entry);
    return `<figure><img alt="${esc(entry)}" src="data:${type};base64,${bytes.toString('base64')}"><figcaption>${esc(entry)}</figcaption></figure>`;
  } catch {
    return `<pre>${esc(`image not found: ${entry}`)}</pre>`;
  }
}

async function renderCheck(r: CheckResult): Promise<string> {
  const evidence = await Promise.all((r.evidence ?? []).map(renderEvidence));
  const timings = r.timings ? Object.entries(r.timings).map(([k, v]) => `${esc(k)}=${v}`).join(', ') : '';
  return [
    `<article class="check ${esc(r.status)}" data-check="${esc(r.id)}">`,
    `<h3><span class="badge">${esc(r.status)}</span> ${esc(r.id)}${r.model ? ` <small>(${esc(r.model)})</small>` : ''}</h3>`,
    `<p>${esc(r.detail)}</p>`,
    timings ? `<p class="timings">${timings}</p>` : '',
    ...evidence,
    '</article>',
  ].join('\n');
}

const statsRow = (name: string, s: Stats) =>
  `<tr><th>${name}</th><td>${s.n}</td><td>${s.mean}</td><td>${s.median}</td><td>${s.p95}</td></tr>`;

const GROUPS: { title: string; statuses: CheckStatus[] }[] = [
  { title: 'Flaky, known-fail and fixed', statuses: ['flaky', 'known-fail', 'fixed'] },
  { title: 'Passed', statuses: ['pass'] },
  { title: 'Skipped', statuses: ['skipped'] },
];

async function renderHtml(run: RunSummary): Promise<string> {
  const blockingIds = new Set(run.blocking);
  const isBlocking = (r: CheckResult) => blockingIds.has(r.id);
  const section = async (title: string, checks: CheckResult[]) =>
    checks.length === 0 ? '' : `<section><h2>${esc(title)} (${checks.length})</h2>\n${(await Promise.all(checks.map(renderCheck))).join('\n')}</section>`;

  const parts: string[] = [];
  if (run.partial) {
    parts.push(
      `<section class="banner"><h2>PARTIAL RUN (--only): ${esc(run.partial.join(', '))}</h2><p>Only these scenarios ran. This report was not uploaded and does not satisfy the release gate.</p></section>`,
    );
  }
  if (!run.cleanup.ok) {
    const failed = run.cleanup.steps.filter((s) => !s.ok);
    parts.push(
      `<section class="banner"><h2>CLEANUP FAILED: the device may not be back as it was</h2><ul>${failed
        .map((s) => `<li>${esc(s.name)}: ${esc(s.error ?? 'failed')}</li>`)
        .join('')}</ul></section>`,
    );
  }
  parts.push(await section('Blocking failures', run.results.filter(isBlocking)));
  for (const g of GROUPS) {
    parts.push(await section(g.title, run.results.filter((r) => !isBlocking(r) && g.statuses.includes(r.status))));
  }
  // Anything else (a fail that is not listed as blocking) still must not vanish from the page.
  const shown = new Set<CheckStatus>(GROUPS.flatMap((g) => g.statuses));
  parts.push(await section('Other', run.results.filter((r) => !isBlocking(r) && !shown.has(r.status))));

  const header = `<header class="${run.outcome}">
<h1>Controller device suite: ${esc(run.outcome.toUpperCase())}</h1>
<dl>
<dt>Version</dt><dd>${esc(run.version)} (${esc(run.gitSha.slice(0, 12))})</dd>
<dt>AppImage sha256</dt><dd><code>${esc(run.appImageSha256)}</code></dd>
<dt>Device</dt><dd>${esc(run.device)}</dd>
<dt>Run</dt><dd>${esc(run.runId)}</dd>
<dt>Started</dt><dd>${esc(run.startedAt)}</dd>
<dt>Ended</dt><dd>${esc(run.endedAt)}</dd>
<dt>Blocking</dt><dd>${run.blocking.length === 0 ? 'none' : esc(run.blocking.join(', '))}</dd>
${run.overrideReason ? `<dt>Override</dt><dd>${esc(run.overrideReason)}</dd>` : ''}
${run.skippedModelsReason ? `<dt>Models skipped</dt><dd>${esc(run.skippedModelsReason)}</dd>` : ''}
</dl>
</header>`;

  const latency = run.latency
    ? `<section><h2>Latency (ms)</h2><table><tr><th></th><th>n</th><th>mean</th><th>median</th><th>p95</th></tr>${statsRow('Loadkit', run.latency.loadkit)}${statsRow('Steam', run.latency.steam)}</table></section>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Controller device suite ${esc(run.version)}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--card:#f4f4f5;--line:#d4d4d8;--bad:#b91c1c;--warn:#a16207;--good:#15803d}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#e8e8e8;--card:#1f1f22;--line:#3f3f46;--bad:#f87171;--warn:#facc15;--good:#4ade80}}
body{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:60rem;padding:1rem}
header.fail h1{color:var(--bad)}header.pass h1{color:var(--good)}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.2rem 1rem}dt{color:var(--warn)}dd{margin:0;overflow-wrap:anywhere}
.banner{border:2px solid var(--bad);padding:0 1rem;border-radius:8px}.banner h2{color:var(--bad)}
.check{background:var(--card);border:1px solid var(--line);border-radius:8px;margin:.6rem 0;padding:.2rem 1rem}
.check h3{margin:.5rem 0}.badge{font:600 12px monospace;text-transform:uppercase;padding:2px 6px;border-radius:4px;border:1px solid var(--line)}
.check.fail .badge{color:var(--bad)}.check.flaky .badge,.check.known-fail .badge{color:var(--warn)}.check.pass .badge,.check.fixed .badge{color:var(--good)}
pre{background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:.4rem .6rem;white-space:pre-wrap;overflow-wrap:anywhere}
img{max-width:100%;height:auto;border:1px solid var(--line)}figure{margin:.5rem 0}figcaption{font-size:12px;opacity:.7}
table{border-collapse:collapse}th,td{border:1px solid var(--line);padding:.2rem .6rem;text-align:right}
</style></head><body>
${header}
${parts.join('\n')}
${latency}
</body></html>
`;
}

export async function writeReport(dir: string, run: RunSummary): Promise<{ json: string; html: string }> {
  await mkdir(dir, { recursive: true });
  const json = join(dir, 'run.json');
  const html = join(dir, 'report.html');
  await writeFile(json, `${JSON.stringify(run, null, 2)}\n`);
  await writeFile(html, await renderHtml(run));
  return { json, html };
}
