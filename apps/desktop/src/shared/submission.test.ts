import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TIP_SENDS, TIP_NEVER_SENT, SUBMISSION_KINDS, KIND_LABELS } from './submission';

/** The site cannot import from this package, so the arrays are pinned equal BY VALUE against
 *  the site's source, exactly as privacy-copy.test.ts pins the heartbeat list. */
function siteArray(name: string): string[] {
  const src = readFileSync(resolve(__dirname, '../../../loadkit-site/lib/privacy-copy.ts'), 'utf8');
  const block = new RegExp(`export const ${name} = \\[([^\\]]*)\\]`, 's').exec(src);
  if (!block) throw new Error(`${name} not found in privacy-copy.ts`);
  const values = [...block[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (values.length === 0) throw new Error(`${name} matched zero strings in privacy-copy.ts - regex is broken`);
  return values;
}

describe('tip disclosure copy', () => {
  it('lists exactly what the site says a tip sends', () => {
    expect([...TIP_SENDS]).toEqual(siteArray('TIP_SENDS'));
  });

  it('lists exactly what the site says a tip never sends', () => {
    expect([...TIP_NEVER_SENT]).toEqual(siteArray('TIP_NEVER_SENT'));
  });

  it('labels every kind', () => {
    for (const k of SUBMISSION_KINDS) expect(KIND_LABELS[k]).toBeTruthy();
  });
});
