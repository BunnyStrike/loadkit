// @vitest-environment node
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { cliHooks, versionOf, type CliDeps } from './cli-hooks';
import type { RunOptions, SuiteRun } from './main';

const opts: RunOptions = { device: 'steammachine-ts', appimage: '/x/Loadkit-0.1.58-x86_64.AppImage', force: false, noUpload: false };

const suiteRun = (over: Partial<SuiteRun> = {}): SuiteRun => ({
  runId: '2026-10-28T12-00-00Z',
  startedAt: Date.UTC(2026, 9, 28, 12, 0, 0),
  finishedAt: Date.UTC(2026, 9, 28, 12, 11, 0),
  device: 'steammachine-ts',
  appImage: { path: opts.appimage, installedPath: '/home/deck/Applications/x', sha256: 'd'.repeat(64) },
  results: [{ id: 'a', scenario: 'S', status: 'pass', detail: 'ok' }],
  blocking: [],
  runnerError: null,
  cleanup: { ok: true, steps: [] },
  exitCode: 0,
  ...over,
});

function setup(over: Partial<CliDeps> = {}, fetchFn?: typeof fetch, runOpts: RunOptions = opts) {
  const log: string[] = [];
  const f = vi.fn(fetchFn ?? (async () => new Response(JSON.stringify({ id: 'uuid-1' }), { status: 200 })));
  const deps: CliDeps = {
    api: { fetch: f as unknown as typeof fetch, token: 'tok', apiOrigin: 'https://api.example.test' },
    outputRoot: mkdtempSync(join(tmpdir(), 'device-suite-cli-')),
    newRunId: () => 'uuid-1',
    version: () => '0.1.58',
    gitSha: () => 'abc123def4560123456789abcdef0123456789ab',
    sha256OfFile: async () => 'e'.repeat(64),
    log: (line) => log.push(line),
    ...over,
  };
  return { hooks: cliHooks(runOpts, deps), deps, log, f };
}

it('report writes the folder under the output root and, with --no-upload, prints its path', async () => {
  const s = setup({}, undefined, { ...opts, noUpload: true });
  await s.hooks.report!(suiteRun({ cleanup: { ok: true, steps: [] }, exitCode: 0 }));
  const line = s.log.find((l) => l.startsWith('report: '))!;
  const html = line.slice('report: '.length);
  expect(html).toContain(join(s.deps.outputRoot, '0.1.58-dddddddddddd-20261028T120000'));
  const json = JSON.parse(readFileSync(html.replace('report.html', 'run.json'), 'utf8'));
  expect(json).toMatchObject({ runId: 'uuid-1', version: '0.1.58', gitSha: 'abc123def4560123456789abcdef0123456789ab', appImageSha256: 'd'.repeat(64), outcome: 'pass' });
});

it('upload sends the same summary the report wrote and prints the run id, then the report path', async () => {
  const s = setup();
  const run = suiteRun();
  await s.hooks.report!(run);
  await s.hooks.upload!(run);
  const body = JSON.parse((s.f.mock.calls[0]![1] as RequestInit).body as string);
  expect(body.runId).toBe('uuid-1');
  expect(s.log.some((l) => l.includes('uploaded run uuid-1'))).toBe(true);
  expect(s.log.at(-1)).toMatch(/^report: /);
});

it('an upload failure is printed prominently and does not throw', async () => {
  const s = setup({}, (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch);
  await s.hooks.upload!(suiteRun());
  expect(s.log.join('\n')).toMatch(/UPLOAD FAILED.*401/);
});

it('a missing token is an upload failure that sends nothing', async () => {
  const s = setup();
  s.deps.api.token = undefined;
  await s.hooks.upload!(suiteRun());
  expect(s.f).not.toHaveBeenCalled();
  expect(s.log.join('\n')).toMatch(/UPLOAD FAILED.*LOADKIT_DEVICE_SUITE_TOKEN/);
});

it('a run whose AppImage was never installed takes the sha from the file itself', async () => {
  const s = setup();
  await s.hooks.upload!(suiteRun({ appImage: null }));
  expect(JSON.parse((s.f.mock.calls[0]![1] as RequestInit).body as string).appImageSha256).toBe('e'.repeat(64));
});

it('an unreadable AppImage cannot be uploaded: nothing is sent and the failure is printed', async () => {
  const s = setup({ sha256OfFile: async () => { throw new Error('ENOENT'); } });
  await s.hooks.upload!(suiteRun({ appImage: null }));
  expect(s.f).not.toHaveBeenCalled();
  expect(s.log.join('\n')).toMatch(/UPLOAD FAILED.*AppImage/);
});

it('previousFlaky asks rig-api about this device', async () => {
  const s = setup({}, (async () => new Response(JSON.stringify({ runId: 'r', flaky: ['feel.repeat'] }), { status: 200 })) as unknown as typeof fetch);
  expect(await s.hooks.previousFlaky!()).toEqual(['feel.repeat']);
  expect(s.f.mock.calls[0]![0]).toContain('device=steammachine-ts');
});

it('versionOf reads the candidate file name, else the fallback', () => {
  expect(versionOf('/x/Loadkit-0.1.58-x86_64.AppImage', '9.9.9')).toBe('0.1.58');
  expect(versionOf('/x/Loadkit-0.1.58.AppImage', '9.9.9')).toBe('0.1.58');
  expect(versionOf('/x/whatever.AppImage', '9.9.9')).toBe('9.9.9');
});

it('a --only run is never uploaded: nothing is sent and the reason is printed', async () => {
  const s = setup({}, undefined, { ...opts, only: ['crash.killGame'] });
  const run = suiteRun();
  await s.hooks.report!(run);
  await s.hooks.upload!(run);
  expect(s.f).not.toHaveBeenCalled();
  expect(s.log.join('\n')).toContain('partial run (--only): not uploaded; the release gate needs a full run');
  expect(s.log.at(-1)).toMatch(/^report: /);
});

it('the report of a --only run says it was partial, in the json and the html; a full run does not', async () => {
  const partial = setup({}, undefined, { ...opts, only: ['a', 'b'], noUpload: true });
  await partial.hooks.report!(suiteRun());
  const html = partial.log.find((l) => l.startsWith('report: '))!.slice('report: '.length);
  expect(JSON.parse(readFileSync(html.replace('report.html', 'run.json'), 'utf8')).partial).toEqual(['a', 'b']);
  expect(readFileSync(html, 'utf8')).toMatch(/PARTIAL RUN.*a, b/);

  const full = setup({}, undefined, { ...opts, noUpload: true });
  await full.hooks.report!(suiteRun());
  const fullHtml = full.log.find((l) => l.startsWith('report: '))!.slice('report: '.length);
  expect(JSON.parse(readFileSync(fullHtml.replace('report.html', 'run.json'), 'utf8'))).not.toHaveProperty('partial');
  expect(readFileSync(fullHtml, 'utf8')).not.toContain('PARTIAL RUN');
});
