import { describe, expect, it } from 'vitest';
import privacyCopy from '../../contracts/privacy-copy.json';
import ingest from '../../contracts/ingest.json';
import {
  KIND_LABELS, MAX_TIP_BODY_CHARS, MAX_TIP_GAME_NAME_CHARS, MAX_TIP_LINKS, SUBMISSION_KINDS,
  TIP_NEVER_SENT, TIP_SENDS,
} from './submission';

/** The site and the hosted API are closed source, so these values are pinned against the snapshots
 *  in contracts/, which the hosted repo keeps in step with its own source. */
function siteArray(name: 'TIP_SENDS' | 'TIP_NEVER_SENT'): string[] {
  const values = privacyCopy[name];
  if (values.length === 0) throw new Error(`${name} is empty in contracts/privacy-copy.json`);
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
  const catalogKinds = ingest.kinds;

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
  it('caps the body where the catalog caps it', () => {
    expect(MAX_TIP_BODY_CHARS).toBe(ingest.maxTextChars);
  });

  it('caps the link count where the catalog caps it', () => {
    expect(MAX_TIP_LINKS).toBe(ingest.maxLinks);
  });

  it("caps the game name where the catalog's NAME_RE caps it", () => {
    expect(MAX_TIP_GAME_NAME_CHARS).toBe(ingest.gameNameMaxChars);
  });
});
