/** True only for a URL whose scheme is exactly `http:` or `https:`, parsed with the `URL`
 *  constructor rather than a regex, so this is real URL semantics and not an approximation.
 *  Deliberately rejects `javascript:`, `data:`, `vbscript:`, `file:`, protocol-relative
 *  `//host` input, and anything that fails to parse.
 *
 *  This is the ONE gate for "safe to treat as a link" across the Rig apps. It decides whether a
 *  benchmark's cited source may render as an `<a href>` (BenchmarkSourceBadge, sources.tsx) and,
 *  in CouchRig, whether a build may publish (lib/perf/citation.ts re-exports this function).
 *  Do not add a second notion of a valid URL elsewhere: render and publish must never be able
 *  to disagree. */
export function isSafeHttpUrl(u: string): boolean {
  try {
    const { protocol } = new URL(u);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
