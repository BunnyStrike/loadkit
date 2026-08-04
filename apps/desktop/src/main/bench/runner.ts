import { join, dirname, resolve, sep } from 'node:path';
import type { RunnerArtifact, RunnerPlatform, RunnerArch, RunnerRelease } from '../../shared/bench-types';
// Reuses appimage.ts's FetchResult shape verbatim rather than declaring a near-duplicate: same
// download contract (streamed body, final `url` for redirect re-checking), same reasons.
import type { FetchResult } from '../installer/appimage';

export interface RunnerDeps {
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  // The userData root (e.g. Electron's app.getPath('userData')), NOT the OS home directory —
  // named `home` to mirror appImagePath's signature in appimage.ts.
  home: string;
  fetchRelease: () => Promise<RunnerRelease>;
  // Last-known-good release doc, persisted alongside the binary (see persistRelease below).
  // Consulted ONLY when fetchRelease() throws — an offline device or an api.getloadkit.com blip
  // must not lock a user out of a benchmark binary they already have and already verified. This
  // is purely an availability fallback: the binary is still fully hash-verified against whatever
  // release doc is in play, cached or live, so there is no security loss — we're trusting a
  // sha256 we already trusted, never skipping verification. SHOULD return null on any read/parse
  // failure, but ensureRunner does not rely on that — it wraps this call itself (see the catch
  // block below) so a real implementation that throws instead still fails closed to ok:false
  // rather than rejecting.
  readCachedRelease: () => RunnerRelease | null;
  // Best-effort persistence of a release doc that was just paired with a successfully
  // verified binary (see the two ok:true return sites). May throw; ensureRunner treats a write
  // failure as non-fatal to the run that just succeeded — only a future offline call is affected.
  writeCachedRelease: (release: RunnerRelease) => void;
  // A token that is DIFFERENT on every call, used to build a per-call-unique temp download path
  // (see tempDownloadPath below) — production wiring should combine process.pid with real
  // randomness (e.g. `${process.pid}-${randomBytes(6).toString('hex')}`) so two ensureRunner
  // calls, even across separate processes, can never collide. May throw; ensureRunner wraps the
  // call itself, so a throwing implementation still fails closed to ok:false rather than
  // rejecting. Its return value is sanitized and containment-checked exactly like `version` is
  // (see tempDownloadPath) before it ever reaches a filesystem call.
  randomId: () => string;
  fetch: (url: string) => Promise<FetchResult>;
  ensureDir: (dir: string) => void;
  writeChunk: (path: string, chunk: Uint8Array) => void;
  chmod: (path: string, mode: number) => void;
  remove: (path: string) => void;
  rename: (from: string, to: string) => void;
  exists: (path: string) => boolean;
  // Only used to re-verify an already-cached file's hash before reusing it — never called on the
  // download path (which hashes while streaming, per appimage.ts's pattern).
  readFile: (path: string) => Uint8Array;
  createHash: () => { update(chunk: Uint8Array): void; digest(): string };
}

export type EnsureRunnerResult = { ok: true; path: string } | { ok: false; error: string };

/** String(err) can itself throw for an object with a throwing toString() — mirrors run.ts's and
 *  service.ts's identical helper, applied here for the same reason (final review, Important 4):
 *  every `String(err)` on this module's failure paths sat INSIDE a catch block whose whole purpose
 *  was to keep ensureRunner's "never rejects" contract, and a hostile/broken error value could
 *  turn that guard into the unhandled rejection it exists to prevent. */
function describeError(err: unknown): string {
  try {
    return String(err);
  } catch {
    return 'unknown error';
  }
}

// Guards against path traversal from a version string that ultimately comes from operator-edited
// CMS data (loadkit-catalog's runner-release collection): sanitize to a safe character set, then
// verify containment under <home>/loadkit/bench, exactly as appImagePath does for app names.
export function runnerCachePath(version: string, home: string): string {
  const safe = version.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safe || safe.startsWith('.') || safe.includes('..')) {
    throw new Error(`invalid runner version: ${version}`);
  }
  const base = resolve(join(home, 'loadkit', 'bench'));
  const full = resolve(join(base, `rigbench-${safe}`));
  if (full !== base + sep + `rigbench-${safe}` && !full.startsWith(base + sep)) {
    throw new Error('path escape');
  }
  return full;
}

// Same sanitize-then-contain discipline as runnerCachePath, applied to the per-call random token
// that builds the temp download path — closes a trust asymmetry the security review flagged:
// `version` was already defended against a hostile/malformed value this way, but `tempPath` was
// built by raw string concatenation with no check at all. `randomId` is a trusted internal dep
// today, not remote data, so this isn't exploitable in practice — but a bad implementation (or a
// future caller that wires something less trustworthy) shouldn't be able to write outside the
// cache directory just because nothing checked.
export function tempDownloadPath(path: string, rawId: string): string {
  const safeId = String(rawId).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeId || safeId.startsWith('.') || safeId.includes('..')) {
    throw new Error('invalid temp download id');
  }
  const dir = dirname(path);
  const full = resolve(`${path}.part.${safeId}`);
  if (!full.startsWith(dir + sep)) {
    throw new Error('temp download path escape');
  }
  return full;
}

// Defensive against a malformed/corrupted release doc (e.g. a hand-edited or truncated persisted
// cache file — see RunnerDeps.readCachedRelease): a non-array `artifacts`, or a garbage element
// within it, must fail closed to "no match" rather than throw out of ensureRunner's contract of
// never rejecting.
export function selectRunnerArtifact(
  artifacts: RunnerArtifact[],
  platform: RunnerPlatform,
  arch: RunnerArch,
): RunnerArtifact | undefined {
  if (!Array.isArray(artifacts)) return undefined;
  return artifacts.find((a) => a && a.platform === platform && a.arch === arch);
}

function toRunnerPlatform(platform: NodeJS.Platform): RunnerPlatform | null {
  if (platform === 'linux') return 'linux';
  if (platform === 'win32') return 'windows';
  // Deliberately no darwin mapping — see bench-types.ts's RunnerPlatform comment.
  return null;
}

function toRunnerArch(arch: NodeJS.Architecture): RunnerArch | null {
  if (arch === 'x64') return 'amd64';
  if (arch === 'arm64') return 'arm64';
  return null;
}

/** Hash an already-cached file for the reuse check. Any read/hash failure is treated as a cache
 *  miss (returns null) rather than thrown — the caller falls through to a fresh, verified
 *  download, which is always safe; refusing outright over a transient read error would not be. */
function hashCachedFile(path: string, deps: RunnerDeps): string | null {
  try {
    const bytes = deps.readFile(path);
    const hasher = deps.createHash();
    hasher.update(bytes);
    return hasher.digest();
  } catch {
    return null;
  }
}

/** Best-effort: pair a successfully-verified binary with the release doc that verified it, so an
 *  offline ensureRunner call can still find it (see RunnerDeps.readCachedRelease). A write
 *  failure here must never fail the run that just succeeded — it only degrades a *future* offline
 *  call back to "no cached release available". */
function persistRelease(release: RunnerRelease, deps: RunnerDeps): void {
  try {
    deps.writeCachedRelease(release);
  } catch {
    // best-effort — see comment above.
  }
}

/** deps.remove may itself throw (a real fs.rmSync can hit a permissions error, or the injected
 *  dep could simply be buggy). ensureRunner's contract is that it never rejects — every cleanup
 *  call on the download path goes through this so a failed best-effort removal can't turn a
 *  documented `ok:false` into a rejected promise. */
function safeRemove(path: string, deps: RunnerDeps): void {
  try {
    deps.remove(path);
  } catch {
    // best-effort — see comment above.
  }
}

/** The reuse-check branch, factored out so every injected call in it (`exists`, the reuse-hit
 *  `chmod`) is guarded in one place rather than left bare in ensureRunner's body — a throw from
 *  any of them must fall through to a fresh, verified download, never reject the whole function.
 *  Returns true only once the file is confirmed present, hash-matching, AND successfully
 *  chmod +x'd; any failure along the way returns false and ensureRunner proceeds to download. */
function tryReuseCachedBinary(path: string, expectedSha256: string, release: RunnerRelease, deps: RunnerDeps): boolean {
  let exists: boolean;
  try {
    exists = deps.exists(path);
  } catch {
    return false;
  }
  if (!exists) return false;

  const cachedDigest = hashCachedFile(path, deps);
  if (!cachedDigest || cachedDigest.toLowerCase() !== expectedSha256.toLowerCase()) return false;

  try {
    // Defensive re-chmod: recovers a file that reached disk complete-and-verified but was never
    // made executable (e.g. a crash between write and chmod). Cheap and idempotent when the file
    // is already 0755. If THIS throws, we cannot confirm the file is actually executable, so we
    // do not trust it — falling through to a fresh download is always safe.
    deps.chmod(path, 0o755);
  } catch {
    return false;
  }
  // Best-effort: also clear a stray un-suffixed "<path>.part" left behind by some other
  // process/attempt. A uniquely-suffixed "<path>.part.<id>" leftover from an interrupted download
  // under the current scheme can't be targeted here without a directory-listing dependency this
  // module doesn't have — that residual is disk-leak-only, not correctness.
  safeRemove(`${path}.part`, deps);
  persistRelease(release, deps);
  return true;
}

/** Ensure the rigbench binary for this platform/arch is present and verified at its cache path,
 *  downloading it if necessary. Guards against RCE via a malicious/tampered download exactly as
 *  appimage.ts's downloadAppImage does: https required (checked before AND after any redirect),
 *  sha256 required, and the digest verified BEFORE chmod +x. We only ever execute a binary whose
 *  hash we checked.
 *
 *  Unlike downloadAppImage, the download lands at a per-call-unique `<path>.part.<id>` first,
 *  gets chmod +x'd THERE, and is only `rename`d into the final `path` once fully verified.
 *  `rename` is atomic, so `path` itself only ever exists in one of two states: absent, or
 *  fully-written + verified + executable — never partially written. That alone fixes a crash
 *  between the final write and chmod leaving a complete-but-non-executable file parked at `path`
 *  forever (its hash matches, so a naive reuse check would report ok:true and every launch
 *  attempt would then fail with EACCES).
 *
 *  The PER-CALL-UNIQUE suffix is the part that matters for concurrency, and is not optional: a
 *  single FIXED temp name (just "<path>.part") does NOT close the concurrent-ensureRunner race —
 *  two calls downloading the same version would share that one buffer (one call's `remove` can
 *  truncate the bytes the other is mid-append into), and because each call's hasher digests the
 *  bytes IT wrote rather than what's actually on disk, the digest check can still pass while the
 *  file on disk is corrupted, leading to a verified-looking `chmod`+`rename` of bad bytes. Giving
 *  every call its own randomly-suffixed temp path removes the shared buffer entirely, so this
 *  can't happen regardless of interleaving.
 *
 *  The reuse check (tryReuseCachedBinary) still chmods defensively on every hit — belt-and-braces
 *  for any file that reached disk complete-and-verified but was never made executable.
 *
 *  This function's contract is that it NEVER rejects, only ever resolves ok:true or ok:false —
 *  every injected dep call that can throw (fetchRelease, readCachedRelease, exists, both chmods,
 *  randomId, remove, ...) is wrapped so a misbehaving dependency degrades to ok:false instead of
 *  an unhandled rejection. tempPath itself goes through the same sanitize-then-contain check as
 *  `path` (see tempDownloadPath) before it ever reaches a filesystem call.
 *
 *  macOS returns ok:false immediately, without consulting the release feed or attempting any
 *  network call — there is no rigbench darwin build and there will not be one. */
export async function ensureRunner(deps: RunnerDeps): Promise<EnsureRunnerResult> {
  const platform = toRunnerPlatform(deps.platform);
  const arch = toRunnerArch(deps.arch);
  if (!platform || !arch) {
    return { ok: false, error: `rigbench has no build for ${deps.platform}/${deps.arch}` };
  }

  let release: RunnerRelease;
  try {
    release = await deps.fetchRelease();
  } catch (err) {
    // Offline, or a feed blip: fall back to whatever release doc last verified a binary on this
    // machine, if any. The binary this points at still gets fully re-hashed below — this only
    // buys back availability, never bypasses verification. readCachedRelease is documented to
    // return null rather than throw, but we don't trust that — a corrupted/hand-edited cache file
    // throwing here must still fail closed to ok:false, not reject.
    let cached: RunnerRelease | null;
    try {
      cached = deps.readCachedRelease();
    } catch {
      cached = null;
    }
    if (!cached) {
      return { ok: false, error: `failed to fetch runner-release feed: ${describeError(err)}` };
    }
    release = cached;
  }
  if (!release.version) {
    return { ok: false, error: 'no current runner release' };
  }

  const artifact = selectRunnerArtifact(release.artifacts, platform, arch);
  if (!artifact) {
    return { ok: false, error: `no rigbench artifact for ${platform}/${arch}` };
  }
  // A defensive shape check, not the primary gate: fetchRunnerRelease (the feed boundary) already
  // requires a well-formed 64-hex sha256 per artifact before one ever reaches here. This just
  // guards against a non-string sneaking in (e.g. a hand-edited cache file) and throwing out of
  // `.toLowerCase()` below rather than failing closed with a clear error.
  if (typeof artifact.sha256 !== 'string' || artifact.sha256.trim().length === 0) {
    return { ok: false, error: 'runner artifact has no sha256 for verification' };
  }

  let parsed: URL;
  try {
    parsed = new URL(artifact.url);
  } catch {
    return { ok: false, error: 'runner download URL must be https' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'runner download URL must be https' };
  }

  let path: string;
  try {
    path = runnerCachePath(release.version, deps.home);
  } catch (err) {
    return { ok: false, error: describeError(err) };
  }

  // A cached copy whose hash already matches is reused without re-downloading.
  if (tryReuseCachedBinary(path, artifact.sha256, release, deps)) {
    return { ok: true, path };
  }

  let tempPath: string;
  try {
    tempPath = tempDownloadPath(path, deps.randomId());
  } catch (err) {
    return { ok: false, error: describeError(err) };
  }

  try {
    const res = await deps.fetch(artifact.url);
    if (!res.ok) {
      safeRemove(tempPath, deps);
      return { ok: false, error: `download failed (${res.status})` };
    }
    try {
      if (new URL(res.url).protocol !== 'https:') {
        safeRemove(tempPath, deps);
        return { ok: false, error: 'download redirected to a non-https URL' };
      }
    } catch {
      safeRemove(tempPath, deps);
      return { ok: false, error: 'invalid final URL' };
    }
    deps.ensureDir(dirname(path));
    // Clear any stale bytes at the TEMP path before writing (defense in depth — a freshly
    // generated per-call-unique name should never already exist) — see downloadAppImage's
    // identical comment on why this must happen before the first writeChunk. The final `path` is
    // never touched until the atomic rename below.
    safeRemove(tempPath, deps);
    const hasher = deps.createHash();
    for await (const c of res.body) {
      deps.writeChunk(tempPath, c);
      hasher.update(c);
    }
    const digest = hasher.digest();
    if (digest.toLowerCase() !== artifact.sha256.toLowerCase()) {
      safeRemove(tempPath, deps);
      return { ok: false, error: 'sha256 mismatch' };
    }
    deps.chmod(tempPath, 0o755);
    deps.rename(tempPath, path);
    persistRelease(release, deps);
    return { ok: true, path };
  } catch (err) {
    safeRemove(tempPath, deps);
    return { ok: false, error: describeError(err) };
  }
}

// Baked into every shipped binary — installed clients keep calling it forever, so this stays on
// the brand-owned domain, not the fleet's internal one. Mirrors catalog.ts's/targets.ts's DEFAULT_URL.
const FALLBACK_RELEASE_URL = 'https://api.getloadkit.com/api/v1/runner-release';

/** Resolve the runner-release feed URL, refusing any override that isn't https (final review,
 *  Important 3).
 *
 *  This is the one env override in Loadkit whose value terminates in `chmod +x` — everything the
 *  feed says decides which binary gets downloaded AND which sha256 it is verified against. Over
 *  plaintext http, an on-path attacker rewrites the feed to supply BOTH halves: an https artifact
 *  URL they control and the matching hash. ensureRunner then does everything right — https
 *  enforced per hop, digest verified before chmod — and still executes the attacker's binary,
 *  because it verified it against the attacker's own hash. Every other defence in this module is
 *  downstream of trusting this document, so the channel it arrives over has to be authenticated.
 *
 *  A bad override is IGNORED (with a warning) rather than fatal: the baked-in https default is a
 *  safe, working value, and taking the whole app down over a mis-set env var would be a worse
 *  failure than quietly declining to honour it. This does mean a local `http://localhost:...`
 *  dev feed no longer works — that is the intended cost; point dev at https. */
export function resolveReleaseUrl(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return FALLBACK_RELEASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    console.warn('[loadkit] ignoring LOADKIT_RUNNER_RELEASE_URL: not a valid URL');
    return FALLBACK_RELEASE_URL;
  }
  if (parsed.protocol !== 'https:') {
    console.warn(`[loadkit] ignoring LOADKIT_RUNNER_RELEASE_URL: ${parsed.protocol}// is not https`);
    return FALLBACK_RELEASE_URL;
  }
  return raw;
}

const DEFAULT_RELEASE_URL = resolveReleaseUrl(process.env.LOADKIT_RUNNER_RELEASE_URL);
const RELEASE_TIMEOUT_MS = 4000;

const RUNNER_PLATFORMS = new Set(['linux', 'windows']);
const RUNNER_ARCHES = new Set(['amd64', 'arm64']);
// A verified sha256 digest is always exactly 64 lowercase/uppercase hex characters. Enforcing
// this shape AT THE FEED BOUNDARY (rather than only checking truthiness downstream) closes two
// distinct problems: a malformed value like "ab" would otherwise be silently indistinguishable
// from a genuine hash mismatch, and a non-string value (e.g. a JSON `true`) would otherwise reach
// `.toLowerCase()` in ensureRunner and throw, getting swallowed into a generic `String(err)`.
const SHA256_RE = /^[0-9a-f]{64}$/i;

/** Validate one artifact row from the wire feed, or drop it. Mirrors loadkit-catalog's own
 *  toArtifact validator in app/api/v1/runner-release/route.ts (same allow-lists, same
 *  fail-per-element-not-per-feed philosophy) so a single malformed row can't take out the whole
 *  release — the other, valid artifacts (e.g. the other platform/arch) still serve. */
function toValidatedArtifact(a: unknown): RunnerArtifact | null {
  if (!a || typeof a !== 'object') return null;
  const r = a as Record<string, unknown>;
  const platform = r.platform;
  const arch = r.arch;
  const url = typeof r.url === 'string' ? r.url.trim() : '';
  const sha256 = typeof r.sha256 === 'string' ? r.sha256.trim() : '';
  if (typeof platform !== 'string' || !RUNNER_PLATFORMS.has(platform)) return null;
  if (typeof arch !== 'string' || !RUNNER_ARCHES.has(arch)) return null;
  if (!url) return null;
  if (!SHA256_RE.test(sha256)) return null;
  return { platform: platform as RunnerPlatform, arch: arch as RunnerArch, url, sha256 };
}

/** Fetch the live runner-release feed. Throws on non-200, timeout, or a malformed body —
 *  ensureRunner turns any throw into an offline-cache fallback (or ok:false with none available).
 *
 *  Deliberately uncached (unlike targets.ts's loadBenchmarkTargets): the release document is a
 *  few hundred bytes, and ensureRunner is only called right before a benchmark run starts, so
 *  always fetching fresh is a negligible cost for guaranteeing the very latest sha256. The
 *  expensive, cacheable artifact is the binary itself, cached at runnerCachePath. */
export async function fetchRunnerRelease(
  deps: { fetchImpl?: typeof fetch; url?: string; timeoutMs?: number } = {},
): Promise<RunnerRelease> {
  const doFetch = deps.fetchImpl ?? fetch;
  const url = deps.url ?? DEFAULT_RELEASE_URL;
  const res = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs ?? RELEASE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`loadkit runner-release ${res.status}`);
  const body: unknown = await res.json();
  const b = body as { version?: unknown; artifacts?: unknown };
  if (typeof b.version !== 'string' || !Array.isArray(b.artifacts)) {
    throw new Error('loadkit runner-release: malformed body');
  }
  const artifacts = b.artifacts.map(toValidatedArtifact).filter((a): a is RunnerArtifact => a !== null);
  return { version: b.version, artifacts };
}
