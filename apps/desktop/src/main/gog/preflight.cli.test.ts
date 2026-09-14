// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('scripts/plan-gog-install.ts');
const request = JSON.parse(readFileSync(resolve('scripts/fixtures/gog-preflight/request.json'), 'utf8'));
const info = JSON.parse(readFileSync(resolve('scripts/fixtures/gog-preflight/info.json'), 'utf8'));
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'loadkit-gog-preflight-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function run(input: unknown = request, metadata: unknown = info) {
  writeFileSync(join(dir, 'request.json'), JSON.stringify(input));
  writeFileSync(join(dir, 'info.json'), JSON.stringify(metadata));
  return spawnSync(process.execPath, ['--import', 'tsx', cli, '--request', join(dir, 'request.json'),
    '--info', join(dir, 'info.json')], { encoding: 'utf8', timeout: 10_000 });
}

describe('offline GOG preflight CLI', () => {
  it('runs the real review command and labels compatibility untested', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'ready', compatibility: 'untested',
      target: { installDir: '/home/test/My Games/Fixture Game' } });
    expect(result.stderr).toBe('');
  });
  it('returns exit 2 for a backend build fallback', () => {
    const result = run(request, { ...info, buildId: 'unrequested-build' });
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ reason: 'build-mismatch' });
  });
  it('reports setup without pretending the tools are already installed', () => {
    const result = run({ ...request, backend: { ...request.backend, available: false } });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'setup-required', requirements: ['install-backend'] });
  });
  it('does not forward credential-shaped input or metadata', () => {
    for (const result of [run({ ...request, token: 'SENTINEL_SECRET' }),
      run(request, { ...info, access_token: 'SENTINEL_SECRET' })]) {
      expect(result.stdout + result.stderr).not.toContain('SENTINEL_SECRET');
      expect(result.status).not.toBe(1);
    }
  });
  it('reports missing input files without echoing a sensitive path', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli,
      '--request', join(dir, 'SENTINEL_SECRET'), '--info', join(dir, 'missing')], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({ error: 'Could not read valid preflight JSON files.' });
    expect(result.stdout + result.stderr).not.toContain('SENTINEL_SECRET');
  });
  it('rejects malformed or oversized JSON without echoing it', () => {
    for (const value of ['{"SENTINEL_SECRET":', ' '.repeat(2 * 1024 * 1024 + 1)]) {
      writeFileSync(join(dir, 'bad.json'), value);
      const result = spawnSync(process.execPath, ['--import', 'tsx', cli, '--request', join(dir, 'bad.json'),
        '--info', join(dir, 'bad.json')], { encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).not.toContain('SENTINEL_SECRET');
    }
  });
  it('rejects repeated or unknown arguments', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli, '--request', 'one', '--request', 'two'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain('Usage:');
  });
});
