import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

describe('status tokens', () => {
  it('defines --danger from rig-ui and exposes it to Tailwind', () => {
    const css = readFileSync(join(__dirname, 'tokens.css'), 'utf8');
    expect(css).toContain('--color-danger: var(--danger)');
    expect(css).toContain('--danger: var(--rig-danger)');
  });

  it('has no hard-coded #ff5f6d fallback in the renderer', () => {
    const offenders = walk(root)
      .filter((f) => /\.(tsx?|css)$/.test(f) && !f.endsWith('tokens.test.ts'))
      .filter((f) => readFileSync(f, 'utf8').includes('ff5f6d'));
    expect(offenders).toEqual([]);
  });

  it('makes no runtime request to fonts.googleapis.com', () => {
    const offenders = walk(root)
      .filter((f) => /\.(tsx?|css|html)$/.test(f) && !f.endsWith('tokens.test.ts'))
      .filter((f) => readFileSync(f, 'utf8').includes('fonts.googleapis.com'));
    expect(offenders).toEqual([]);
  });
});
