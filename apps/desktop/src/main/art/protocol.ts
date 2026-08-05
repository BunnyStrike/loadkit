import { net, protocol } from 'electron';
import { realpathSync } from 'node:fs';
import { normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Serves local files (Steam's own library-cache art, and our own art-cache) to the renderer.
 *
 *  Two real risks made this necessary rather than just using `file://` (see art/resolve.ts's
 *  comment and the Task 8b brief): Chromium blocks `file://` subresources from an `http://`
 *  page (the renderer's dev origin), and even once that's worked around, a handler that will
 *  serve ANY path handed to it turns a malformed or malicious URL into arbitrary local file
 *  disclosure. Everything below exists to make that impossible: only files under an explicit
 *  allowlist of roots are ever served, traversal is rejected, and a symlink inside an allowed
 *  root that points outside it is caught by re-checking the REAL (symlink-resolved) path, not
 *  just the lexical one. Anything rejected is a 404, never a throw. */
export const LOADKIT_ART_SCHEME = 'loadkit-art';

/** Build the URL the renderer loads for a local art file. Reuses `pathToFileURL`'s own
 *  percent-encoding (special characters, unicode, spaces) rather than hand-rolling it — the
 *  only difference from a real `file://` URL is the scheme prefix. */
export function artUrlFor(absPath: string): string {
  const fileHref = pathToFileURL(absPath).href; // e.g. 'file:///steam/librarycache/620/x.png'
  return LOADKIT_ART_SCHEME + fileHref.slice('file'.length);
}

/** Lexical guard: decode the URL to an absolute filesystem path and confirm it falls under one
 *  of `allowedRoots`. Returns null (never throws) for anything that doesn't check out.
 *
 *  Two traps this specifically defends against:
 *  - Prefix confusion: compared against `root + path.sep`, not a bare `startsWith(root)` — a
 *    sibling directory like `/steam/librarycache-evil` shares the text prefix but is not inside
 *    `/steam/librarycache`.
 *  - Encoded-slash traversal: the WHATWG URL parser already collapses a literal (or
 *    percent-encoded, e.g. `%2e%2e`) `..` SEGMENT while parsing — but `%2f` is not a segment
 *    separator to the parser, so a path like `librarycache/%2e%2e%2fetc/passwd` still looks
 *    like one harmless segment at parse time. Decoding it late would reveal a brand-new `..`
 *    that no earlier check ever saw. `fileURLToPath` performs the same decode Node uses for
 *    real `file://` URLs and — deliberately, as a Node security fix — THROWS on an encoded
 *    slash instead of silently decoding it, so that case is rejected outright here rather than
 *    slipping through as a resolved path. */
export function resolvePathForUrl(url: string, allowedRoots: string[]): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${LOADKIT_ART_SCHEME}:`) return null;

  let decoded: string;
  try {
    decoded = fileURLToPath('file:' + parsed.href.slice(parsed.protocol.length));
  } catch {
    return null;
  }

  const resolved = normalize(decoded);
  for (const root of allowedRoots) {
    const normalizedRoot = normalize(root);
    if (resolved === normalizedRoot || resolved.startsWith(normalizedRoot + sep)) return resolved;
  }
  return null;
}

/** Defense in depth beyond the lexical check: a symlink INSIDE an allowed root can point
 *  anywhere on disk, and `resolvePathForUrl` only ever sees the link's own path, never its
 *  target. This resolves the REAL path (`fs.realpathSync`, injected so it stays unit-testable
 *  without touching a real filesystem) and re-validates that against the allowed roots before
 *  any bytes would be served. A missing file (realpath throws ENOENT) is treated the same as an
 *  out-of-bounds path — a 404, not a crash — and out-of-bounds short-circuits BEFORE ever
 *  calling `realpath`, so a lexically-rejected path never touches the disk at all. */
export function resolveRealPathForUrl(
  url: string,
  allowedRoots: string[],
  deps: { realpath: (p: string) => string } = { realpath: (p) => realpathSync(p) },
): string | null {
  const lexical = resolvePathForUrl(url, allowedRoots);
  if (!lexical) return null;

  let real: string;
  try {
    real = deps.realpath(lexical);
  } catch {
    return null;
  }

  const resolved = normalize(real);
  for (const root of allowedRoots) {
    const normalizedRoot = normalize(root);
    if (resolved === normalizedRoot || resolved.startsWith(normalizedRoot + sep)) return resolved;
  }
  return null;
}

/** Must run before the app's `ready` event — Electron only accepts privileged-scheme
 *  registration up to that point. `standard` + `supportFetchAPI` are what let the renderer
 *  actually load `loadkit-art://` subresources (an unprivileged custom scheme is NOT usable as
 *  an `<img src>` from an `http://` origin — verified against Electron's own docs, since this is
 *  exactly the class of bug this task exists to fix); `secure` marks it as a trustworthy origin
 *  so it is never treated as mixed content. */
export function registerArtProtocolScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: LOADKIT_ART_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** Must run after the app is ready. Serves a resolved path via `net.fetch` on its `file://`
 *  form (Electron's documented pattern — correct content-type/streaming for free) and returns a
 *  plain 404 `Response` for anything the guard rejects, never throwing out of the handler.
 *
 *  WHICH guard this calls is the security decision, not an implementation detail: the guards
 *  below are both exported and both thoroughly tested, but only `resolveRealPathForUrl` follows
 *  symlinks, and it is this wiring that decides which one actually serves bytes. Downgrading
 *  this line to the lexical `resolvePathForUrl` drops the symlink-escape defense entirely while
 *  every guard unit test stays green — so `registerArtProtocol` itself is tested, with `realpath`
 *  injectable purely so that test can drive a symlink escape without touching a real filesystem.
 *  Production callers pass nothing and get `fs.realpathSync`. */
export function registerArtProtocol(
  allowedRoots: string[],
  deps: { realpath: (p: string) => string } = { realpath: (p) => realpathSync(p) },
): void {
  protocol.handle(LOADKIT_ART_SCHEME, (request) => {
    const path = resolveRealPathForUrl(request.url, allowedRoots, deps);
    if (!path) return new Response('Not Found', { status: 404 });
    return net.fetch(pathToFileURL(path).toString());
  });
}
