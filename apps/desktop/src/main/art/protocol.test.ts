import { describe, expect, it } from 'vitest';
import { LOADKIT_ART_SCHEME, artUrlFor, resolvePathForUrl, resolveRealPathForUrl } from './protocol';

describe('resolvePathForUrl', () => {
  it('serves a file inside an allowed root', () => {
    expect(resolvePathForUrl('loadkit-art:///steam/librarycache/620/logo.png',
      ['/steam/librarycache'])).toBe('/steam/librarycache/620/logo.png');
  });

  it('REFUSES traversal out of an allowed root', () => {
    expect(resolvePathForUrl('loadkit-art:///steam/librarycache/../../etc/passwd',
      ['/steam/librarycache'])).toBeNull();
  });

  it('REFUSES a path in no allowed root', () => {
    expect(resolvePathForUrl('loadkit-art:///etc/passwd', ['/steam/librarycache'])).toBeNull();
  });

  // Prefix confusion: a bare `startsWith(root)` would let a SIBLING directory that merely
  // shares the root as a string prefix pass as if it were inside it.
  it('REFUSES a sibling directory whose name merely shares the root as a text prefix', () => {
    expect(resolvePathForUrl('loadkit-art:///steam/librarycache-evil/x.png',
      ['/steam/librarycache'])).toBeNull();
  });

  // The WHATWG URL parser already collapses a LITERAL `%2e%2e` (or `..`) segment during
  // parsing, before our code ever sees it — but an ENCODED SLASH (`%2f`) is not a segment
  // separator to the parser, so decoding it late (after the traversal check ran) would reveal
  // a brand-new `..` segment that was invisible to any check performed on the still-encoded
  // string. This must be rejected, not silently decoded into a traversal.
  it('REFUSES an encoded-slash traversal that only becomes ".." after decoding', () => {
    expect(resolvePathForUrl('loadkit-art:///steam/librarycache/%2e%2e%2fetc/passwd',
      ['/steam/librarycache'])).toBeNull();
  });

  it('REFUSES a URL on a different scheme entirely (e.g. file:)', () => {
    expect(resolvePathForUrl('file:///etc/passwd', ['/steam/librarycache'])).toBeNull();
  });

  it('REFUSES a malformed URL rather than throwing', () => {
    expect(resolvePathForUrl('not a url', ['/steam/librarycache'])).toBeNull();
  });
});

describe('resolveRealPathForUrl (symlink escape defense-in-depth)', () => {
  // A symlink INSIDE an allowed root can point anywhere on disk — the lexical check above
  // only sees the link's own path, never its target. This layer resolves the real path
  // (fs.realpathSync, injected here) and re-checks it against the allowed roots.
  it('REFUSES a symlink that resolves outside every allowed root', () => {
    expect(resolveRealPathForUrl(
      'loadkit-art:///steam/librarycache/620/logo.png',
      ['/steam/librarycache'],
      { realpath: () => '/etc/passwd' },
    )).toBeNull();
  });

  it('serves a path whose real (symlink-resolved) location is still inside an allowed root', () => {
    expect(resolveRealPathForUrl(
      'loadkit-art:///steam/librarycache/620/logo.png',
      ['/steam/librarycache'],
      { realpath: (p) => p },
    )).toBe('/steam/librarycache/620/logo.png');
  });

  it('treats a missing file (realpath throws ENOENT) as a 404, not a crash', () => {
    expect(resolveRealPathForUrl(
      'loadkit-art:///steam/librarycache/620/logo.png',
      ['/steam/librarycache'],
      { realpath: () => { throw new Error('ENOENT'); } },
    )).toBeNull();
  });

  it('rejects up front (never calls realpath) when the lexical path is already out of bounds', () => {
    let called = false;
    expect(resolveRealPathForUrl(
      'loadkit-art:///etc/passwd',
      ['/steam/librarycache'],
      { realpath: () => { called = true; return '/etc/passwd'; } },
    )).toBeNull();
    expect(called).toBe(false);
  });
});

describe('artUrlFor', () => {
  it('produces a URL on the loadkit-art scheme for an absolute path', () => {
    expect(artUrlFor('/steam/librarycache/620/logo.png'))
      .toBe(`${LOADKIT_ART_SCHEME}:///steam/librarycache/620/logo.png`);
  });

  it('round-trips through resolvePathForUrl', () => {
    const path = '/steam/librarycache/620/library_600x900.jpg';
    expect(resolvePathForUrl(artUrlFor(path), ['/steam/librarycache'])).toBe(path);
  });
});
