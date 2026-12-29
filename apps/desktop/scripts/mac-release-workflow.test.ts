// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// This repository is public. These pin the rules that keep the Developer ID away from pull requests.
const workflows = new URL('../../../.github/workflows/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, workflows), 'utf8');
const code = (text: string) => text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
const release = code(read('mac-release.yml'));
const jobs = release.slice(release.indexOf('\njobs:\n') + 7).split(/^ {2}(?=[\w-]+:$)/m).filter(j => j.trim() !== '');
const job = (name: string) => jobs.find(j => j.startsWith(`${name}:`)) ?? '';

describe('mac-release.yml', () => {
  it('starts by hand only', () => {
    expect(/^on:\n((?: .*\n|\n)+)/m.exec(release)?.[1].trim()).toBe('workflow_dispatch:');
    expect(job('build')).toContain("if: github.ref == 'refs/heads/main'");
  });
  it('gives the secrets to the sign job alone, behind the approved environment', () => {
    expect(jobs.map(j => j.split(':')[0])).toEqual(['build', 'sign']);
    expect(job('build')).not.toMatch(/secrets\.|environment:/);
    expect(job('sign')).toMatch(/^ {4}environment: mac-release$/m);
    const used = [...job('sign').matchAll(/secrets\.(\w+)/g)].map(m => m[1]).sort();
    expect(used).toEqual(['MACOS_CERT_P12', 'MACOS_CERT_PASSWORD', 'NOTARY_ISSUER_ID', 'NOTARY_KEY_ID', 'NOTARY_KEY_P8']);
  });
  it('can only read the repository, and uses no cache', () => {
    expect(release.match(/permissions:\n(?: +.*\n)+/g)).toEqual(['permissions:\n  contents: read\n']);
    expect(release).not.toMatch(/\bcache:|github\.token/);
    expect(release.match(/persist-credentials: false/g)).toHaveLength(release.match(/actions\/checkout@/g)!.length);
  });
  it('runs no npm package where the secrets are, and pins its actions', () => {
    expect(job('sign')).not.toMatch(/\b(pnpm|npm|npx|corepack)\b/);
    expect(code(readFileSync(new URL('./sign-mac-ci.sh', import.meta.url), 'utf8'))).not.toMatch(/\b(pnpm|npm|npx|corepack)\b/);
    for (const [, ref] of release.matchAll(/uses: (\S+)/g)) expect(ref).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe('every other workflow', () => {
  it('uses no secret, no environment and no pull_request_target', () => {
    for (const name of readdirSync(workflows).filter(f => f !== 'mac-release.yml')) {
      expect(code(read(name)), name).not.toMatch(/secrets[.[]|^\s*environment:|pull_request_target|secrets: inherit/m);
    }
  });
  it('and none runs on a machine of ours', () => {
    for (const name of readdirSync(workflows)) expect(code(read(name)), name).not.toContain('self-hosted');
  });
});
