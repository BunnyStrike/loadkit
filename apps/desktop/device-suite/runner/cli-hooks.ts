// What the real command line does after a run: write the report, upload it, and look up last
// run's flaky checks. Kept apart from main.ts so tests can drive it with a fake fetch.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunDeps, RunOptions, SuiteRun } from './main';
import { buildRunSummary, reportDir, writeReport, type RunSummary } from './report';
import { fetchPreviousFlaky, uploadRun, type ApiDeps } from './upload';

export interface CliDeps {
  api: ApiDeps;
  outputRoot: string;
  newRunId(): string;
  /** The candidate's version, from its file name or else the app's package.json. */
  version(appimage: string): string;
  gitSha(): string;
  /** Used when the run stopped before the candidate was installed and hashed. */
  sha256OfFile(path: string): Promise<string>;
  log(line: string): void;
}

/** `Loadkit-0.1.58-x86_64.AppImage` is 0.1.58; any other name falls back. */
export function versionOf(appimage: string, fallback: string): string {
  return basename(appimage).match(/^Loadkit-(\d+\.\d+\.\d+[^-]*)(?:-.*)?\.AppImage$/)?.[1] ?? fallback;
}

const SHA256 = /^[0-9a-f]{64}$/;

export function cliHooks(opts: RunOptions, d: CliDeps): NonNullable<RunDeps['hooks']> {
  let built: { run: SuiteRun; summary: RunSummary } | undefined;
  let reportHtml: string | undefined;

  // The report and the upload must describe the same run with the same id.
  async function summaryOf(run: SuiteRun): Promise<RunSummary> {
    if (built?.run === run) return built.summary;
    let appImageSha256 = run.appImage?.sha256;
    if (!appImageSha256) appImageSha256 = await d.sha256OfFile(opts.appimage).catch(() => 'unknown');
    const summary = buildRunSummary(run, {
      runId: d.newRunId(),
      version: d.version(opts.appimage),
      gitSha: d.gitSha(),
      appImageSha256,
    }, { partial: opts.only });
    built = { run, summary };
    return summary;
  }

  return {
    previousFlaky: () => fetchPreviousFlaky(opts.device, d.api),

    async report(run) {
      const summary = await summaryOf(run);
      const out = await writeReport(reportDir(d.outputRoot, summary), summary);
      reportHtml = out.html;
      if (opts.noUpload) d.log(`report: ${out.html}`);
    },

    async upload(run) {
      const summary = await summaryOf(run);
      if (summary.partial) {
        // The gate treats the newest run for a sha as authoritative, so a subset must never be stored as a pass.
        d.log('partial run (--only): not uploaded; the release gate needs a full run');
      } else if (!SHA256.test(summary.appImageSha256)) {
        d.log('UPLOAD FAILED: the candidate AppImage could not be read, so the run has no sha256 to release against');
      } else {
        const sent = await uploadRun(summary, d.api);
        d.log(sent.ok ? `uploaded run ${sent.id}` : `UPLOAD FAILED: ${sent.reason} (the release gate will refuse this AppImage until a run is uploaded)`);
      }
      if (reportHtml) d.log(`report: ${reportHtml}`);
    },
  };
}

// The real thing, used by the command line.

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

export const realDeps = {
  newRunId: () => randomUUID(),
  version: (appimage: string) => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    return versionOf(appimage, pkg.version);
  },
  gitSha: () => {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    } catch {
      // Not the error text: rig-api caps the field at 64 characters and the publish gate compares it with the build record's commit.
      return 'unknown';
    }
  },
  sha256OfFile: (path: string) =>
    new Promise<string>((resolve, reject) => {
      const hash = createHash('sha256');
      createReadStream(path).on('data', (c) => hash.update(c)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
    }),
};
