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

  // Multiple leading slashes ('////etc/passwd') is a classic path-vs-authority confusion:
  // some parsers treat the extra slash as introducing an authority (host) component and only
  // check the remainder against the allowlist. Here the WHATWG URL parser leaves the host
  // empty (no authority was actually present) and folds the doubled slash into the pathname
  // ('//etc/passwd'), which `normalize()` then collapses to '/etc/passwd' before the root
  // check runs — so it's rejected the same as any other out-of-root path, not smuggled through.
  it('REFUSES multi-slash traversal ("////etc/passwd")', () => {
    expect(resolvePathForUrl('loadkit-art:////etc/passwd', ['/steam/librarycache'])).toBeNull();
  });

  // A non-empty host/authority component ('loadkit-art://evil-host/...') is attacker-controlled
  // and never checked against anything — if it were silently ignored and only the pathname
  // compared, this would be a free bypass. It isn't: resolvePathForUrl reconstructs a `file:`
  // URL from the parsed href (including whatever host was present) before calling
  // `fileURLToPath`, and `file:` URLs are only valid with an empty or 'localhost' host — Node
  // throws `ERR_INVALID_FILE_URL_HOST` for anything else, which is caught and rejected here.
  it('REFUSES a URL with a non-empty host/authority component', () => {
    expect(resolvePathForUrl('loadkit-art://evil-host/etc/passwd', ['/steam/librarycache'])).toBeNull();
  });

  // Backslashes are NOT a path separator to the WHATWG URL parser for an arbitrary scheme —
  // 'loadkit-art' is not one of the spec's "special" schemes (http/https/ws/wss/ftp/file), so a
  // literal backslash in `loadkit-art://...` is just an ordinary character, not a segment
  // break, when the URL is first parsed. This is currently safe only because of what happens
  // NEXT, not because backslashes are handled at that first parse: resolvePathForUrl rebuilds
  // the decoded href as a `file:` URL string and hands it to `fileURLToPath`, and `file:` IS a
  // WHATWG special scheme — backslashes ARE path separators when Node reparses under `file:`,
  // so the `..` segments they form are collapsed by that second parse, same as literal
  // forward-slash dot-segments. This mechanism is invisible from reading resolvePathForUrl's
  // guard loop alone (it lives entirely inside the special/non-special distinction between the
  // two schemes) — a future refactor that stopped funnelling through a `file:` reparse (e.g.
  // "simplifying" to read `parsed.pathname` directly) would silently lose this collapse.
  it('REFUSES a backslash/mixed-separator traversal ("..\\\\..\\\\etc\\\\passwd")', () => {
    expect(resolvePathForUrl('loadkit-art:///steam/librarycache/..\\..\\etc/passwd',
      ['/steam/librarycache'])).toBeNull();
  });

  // Double-encoding ('%252e%252e%252f' — i.e. '%25' + '2e' etc., where %25 is an encoded '%')
  // is a classic filter-bypass shape: a guard that decodes twice would see this become a real
  // '../' traversal on the second pass. `fileURLToPath` performs exactly ONE decode pass (the
  // same single pass a real `file://` URL gets), so '%252e%252e%252f' decodes only as far as
  // the literal three-character string '%2e%2e%2f' — no new '/' or '..' segment is ever
  // introduced. The result stays CONTAINED as one (nonsensical, harmless) filename segment
  // under the allowed root rather than being rejected outright — pinned here as the exact
  // resolved value so a future change to the decode/normalize order has something to break.
  it('CONTAINS a double-encoded-slash traversal attempt rather than resolving it to "../"', () => {
    expect(resolvePathForUrl('loadkit-art:///steam/librarycache/%252e%252e%252fetc/passwd',
      ['/steam/librarycache'])).toBe('/steam/librarycache/%2e%2e%2fetc/passwd');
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
