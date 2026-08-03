import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOADKIT_ART_SCHEME, artUrlFor, registerArtProtocol, resolvePathForUrl, resolveRealPathForUrl,
} from './protocol';

// Electron is not loadable in a plain vitest process; only `protocol.handle` and `net.fetch` are
// touched, and the point of the wiring test below is WHICH guard the handler calls, so a
// recording double is enough.
const handlers = new Map<string, (req: { url: string }) => Response | Promise<Response>>();
const netFetch = vi.fn(async (url: string) => new Response(`bytes of ${url}`, { status: 200 }));
vi.mock('electron', () => ({
  protocol: {
    handle: (scheme: string, handler: (req: { url: string }) => Response | Promise<Response>) => {
      handlers.set(scheme, handler);
    },
    registerSchemesAsPrivileged: vi.fn(),
  },
  net: { fetch: (url: string) => netFetch(url) },
}));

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

  // Multiple leading slashes ('////etc/passwd') is a classic path-vs-authority confusion in
  // some URL-consuming code: the extra slash gets misread as introducing an authority (host)
  // component, and only the remainder after it gets checked against the allowlist — sometimes
  // opening a bypass if that remainder is then treated as relative to something unexpected.
  // Traced in a Node REPL: here the WHATWG URL parser reads the run of leading slashes as an
  // (empty) authority marker and folds everything else into the pathname as-is — no host is
  // introduced, and nothing is stripped or reinterpreted relative to a new root. The resulting
  // decoded path ('//etc/passwd') simply never starts with the allowed root, exactly like the
  // plain out-of-root case above — `normalize()`'s collapsing of the doubled slash is NOT what
  // decides this one; the plain root-prefix check already fails on the un-normalized value.
  // This test exists to confirm multiple leading slashes are not a distinct bypass route of
  // their own, not because any specific line of the guard has to work harder to stop it.
  it('REFUSES multi-slash traversal ("////etc/passwd")', () => {
    expect(resolvePathForUrl('loadkit-art:////etc/passwd', ['/steam/librarycache'])).toBeNull();
  });

  // A non-empty host/authority component ('loadkit-art://evil-host/...') is attacker-controlled
  // and never checked against anything — if it were silently ignored and only the pathname
  // compared, this would be a free bypass. The pathname here MUST be one that would otherwise
  // pass (i.e. sits under the allowed root) — pairing a spoofed host with an already-out-of-root
  // path (e.g. '/etc/passwd') would pass for a reason unrelated to host handling, since a
  // pathname-only implementation that ignores the host entirely would ALSO reject it, and the
  // test would keep passing even if host validation were deleted. Confirmed the contrapositive
  // in a Node REPL: a stripped-down guard that reads only `parsed.pathname` (never touching
  // `.host`) correctly rejects `loadkit-art://evil-host/etc/passwd` (out of root either way) but
  // WRONGLY SERVES `loadkit-art://evil-host/steam/librarycache/620/logo.png` (in-root pathname,
  // spoofed host ignored) — that second URL is the one that actually exercises host handling,
  // so it's the one pinned here. The real guard rejects it because resolvePathForUrl
  // reconstructs a `file:` URL from the parsed href (host included) before calling
  // `fileURLToPath`, and `file:` URLs are only valid with an empty or 'localhost' host — Node
  // throws `ERR_INVALID_FILE_URL_HOST` for anything else, caught and rejected here.
  it('REFUSES a spoofed host paired with an otherwise-valid in-root pathname', () => {
    expect(resolvePathForUrl('loadkit-art://evil-host/steam/librarycache/620/logo.png',
      ['/steam/librarycache'])).toBeNull();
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

// Test-integrity gap found by mutation on the whole-branch review: BOTH guards are exported and
// both are exhaustively tested above, but nothing pinned which one the request handler actually
// calls. Swapping the serving path to the lexical `resolvePathForUrl` drops the symlink-escape
// defense — a file-disclosure regression — and left all 32 art tests green. These two tests pin
// the wiring itself, by making the LEXICAL and REAL answers disagree: a path that is in-root
// lexically but whose realpath escapes. Only a handler on the realpath-checking variant 404s it.
describe('registerArtProtocol (the guard the handler actually serves through)', () => {
  const ROOTS = ['/steam/librarycache'];
  const IN_ROOT = 'loadkit-art:///steam/librarycache/620/logo.png';

  beforeEach(() => {
    handlers.clear();
    netFetch.mockClear();
  });

  it('404s a symlink inside the root that resolves OUTSIDE it, and serves no bytes', async () => {
    registerArtProtocol(ROOTS, { realpath: () => '/etc/passwd' });
    const handler = handlers.get(LOADKIT_ART_SCHEME)!;
    // Sanity: this URL passes the LEXICAL guard, so a 404 here can only come from the realpath
    // re-check — otherwise the test would pass for the wrong reason (already out of root).
    expect(resolvePathForUrl(IN_ROOT, ROOTS)).toBe('/steam/librarycache/620/logo.png');

    const res = await handler({ url: IN_ROOT });
    expect(res.status).toBe(404);
    expect(netFetch).not.toHaveBeenCalled();
  });

  it('serves the REAL (symlink-resolved) path, not the requested one', async () => {
    // The link resolves to a different, still-allowed file: the bytes fetched must be the
    // resolved target, proving the handler serves what the realpath guard returned.
    registerArtProtocol(ROOTS, { realpath: () => '/steam/librarycache/620/real.png' });
    const handler = handlers.get(LOADKIT_ART_SCHEME)!;

    const res = await handler({ url: IN_ROOT });
    expect(res.status).toBe(200);
    expect(netFetch).toHaveBeenCalledWith('file:///steam/librarycache/620/real.png');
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
