import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  KIND_LABELS, MAX_TIP_BODY_CHARS, MAX_TIP_GAME_NAME_CHARS, MAX_TIP_LINKS, SUBMISSION_KINDS,
  TIP_NEVER_SENT, TIP_SENDS,
} from './submission';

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

// The CATALOG is the authority on which kinds exist; this package cannot import from it, so the
// list is pinned against that file's source text - the same idiom siteArray above uses for the
// disclosure copy. Without this, a kind renamed in the catalog leaves this panel offering a value
// the server refuses: the user picks it, writes a tip, and gets a 400 that no test anywhere
// predicted.
describe('SUBMISSION_KINDS is pinned to the catalog', () => {
  const source = readFileSync(resolve(__dirname, '../../../loadkit-catalog/lib/submission-handlers.ts'), 'utf8');
  const found = /export const SUBMISSION_KINDS = \[([^\]]+)\]/.exec(source);
  if (!found) throw new Error('SUBMISSION_KINDS not found in submission-handlers.ts - update this pin');
  const catalogKinds = [...found[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

  it('found a non-empty array to pin against', () => {
    expect(catalogKinds.length).toBeGreaterThan(0);
  });

  it('offers exactly the kinds the catalog accepts, in the same order', () => {
    expect([...SUBMISSION_KINDS]).toEqual(catalogKinds);
  });
});

// The client caps exist only to keep the user off a refusal they cannot see coming, so they are
// worth nothing if they drift from the numbers the server actually enforces.
describe('the client caps are the catalog caps', () => {
  const source = readFileSync(resolve(__dirname, '../../../loadkit-catalog/lib/submission-handlers.ts'), 'utf8');
  const constant = (name: string) => {
    const found = new RegExp(`export const ${name} = (\\d+)`).exec(source);
    if (!found) throw new Error(`${name} not found in submission-handlers.ts - update this pin`);
    return Number(found[1]);
  };

  it('caps the body where the catalog caps it', () => {
    expect(MAX_TIP_BODY_CHARS).toBe(constant('MAX_TEXT_CHARS'));
  });

  it('caps the link count where the catalog caps it', () => {
    expect(MAX_TIP_LINKS).toBe(constant('MAX_LINKS'));
  });

  it("caps the game name where the catalog's NAME_RE caps it", () => {
    const found = /const NAME_RE = \/\^\[\^\\p\{Cc\}\]\{1,(\d+)\}\$\/u/.exec(source);
    if (!found) throw new Error('NAME_RE not found in submission-handlers.ts - update this pin');
    expect(MAX_TIP_GAME_NAME_CHARS).toBe(Number(found[1]));
  });
});
