// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// This repository is public. These pin the rules that keep the release build out of a pull request's reach.
const text = readFileSync(new URL('../../../.github/workflows/linux-release.yml', import.meta.url), 'utf8');
const workflow = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');

describe('linux-release.yml', () => {
  it('starts by hand only, on main', () => {
    expect(/^on:\n((?: .*\n|\n)+)/m.exec(workflow)?.[1]?.trim()).toBe('workflow_dispatch:');
    expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
  });
  it('can only read the repository, and holds no secret', () => {
    expect(workflow.match(/permissions:\n(?: +.*\n)+/g)).toEqual(['permissions:\n  contents: read\n']);
    expect(workflow).not.toMatch(/secrets[.[]|^\s*environment:|github\.token/m);
    expect(workflow).toContain('persist-credentials: false');
  });
  it('pins its actions and uses no cache', () => {
    const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(m => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) expect(ref).toMatch(/@[0-9a-f]{40}$/);
    expect(workflow).not.toMatch(/\bcache:/);
  });
});
