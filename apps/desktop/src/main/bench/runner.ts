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
  fetch: (url: string) => Promise<FetchResult>;
  ensureDir: (dir: string) => void;
  writeChunk: (path: string, chunk: Uint8Array) => void;
  chmod: (path: string, mode: number) => void;
  remove: (path: string) => void;
  exists: (path: string) => boolean;
  // Only used to re-verify an already-cached file's hash before reusing it — never called on the
  // download path (which hashes while streaming, per appimage.ts's pattern).
  readFile: (path: string) => Uint8Array;
  createHash: () => { update(chunk: Uint8Array): void; digest(): string };
}

export type EnsureRunnerResult = { ok: true; path: string } | { ok: false; error: string };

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

export function selectRunnerArtifact(
  artifacts: RunnerArtifact[],
  platform: RunnerPlatform,
  arch: RunnerArch,
): RunnerArtifact | undefined {
  return artifacts.find((a) => a.platform === platform && a.arch === arch);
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

/** Ensure the rigbench binary for this platform/arch is present and verified at its cache path,
 *  downloading it if necessary. Guards against RCE via a malicious/tampered download exactly as
 *  appimage.ts's downloadAppImage does: https required (checked before AND after any redirect),
 *  sha256 required, the destination truncated before any bytes are written (so fresh bytes can
 *  never be appended to stale ones and pass a hash computed only over the new chunks), and the
 *  digest verified BEFORE chmod +x. We only ever execute a binary whose hash we checked.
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
    return { ok: false, error: `failed to fetch runner-release feed: ${String(err)}` };
  }
  if (!release.version) {
    return { ok: false, error: 'no current runner release' };
  }

  const artifact = selectRunnerArtifact(release.artifacts, platform, arch);
  if (!artifact) {
    return { ok: false, error: `no rigbench artifact for ${platform}/${arch}` };
  }
  if (!artifact.sha256) {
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
    return { ok: false, error: String(err) };
  }

  // A cached copy whose hash already matches is reused without re-downloading. Any other
  // outcome (missing, unreadable, mismatched) falls through to a fresh verified download, which
  // truncates this same path before writing.
  if (deps.exists(path)) {
    const cachedDigest = hashCachedFile(path, deps);
    if (cachedDigest && cachedDigest.toLowerCase() === artifact.sha256.toLowerCase()) {
      return { ok: true, path };
    }
  }

  try {
    const res = await deps.fetch(artifact.url);
    if (!res.ok) {
      deps.remove(path);
      return { ok: false, error: `download failed (${res.status})` };
    }
    try {
      if (new URL(res.url).protocol !== 'https:') {
        deps.remove(path);
        return { ok: false, error: 'download redirected to a non-https URL' };
      }
    } catch {
      deps.remove(path);
      return { ok: false, error: 'invalid final URL' };
    }
    deps.ensureDir(dirname(path));
    // Clear any stale bytes (a prior partial/failed download, or an old cached copy that just
    // failed the hash check above) before writing — see downloadAppImage's identical comment on
    // why this must happen before the first writeChunk.
    deps.remove(path);
    const hasher = deps.createHash();
    for await (const c of res.body) {
      deps.writeChunk(path, c);
      hasher.update(c);
    }
    const digest = hasher.digest();
    if (digest.toLowerCase() !== artifact.sha256.toLowerCase()) {
      deps.remove(path);
      return { ok: false, error: 'sha256 mismatch' };
    }
    deps.chmod(path, 0o755);
    return { ok: true, path };
  } catch (err) {
    deps.remove(path);
    return { ok: false, error: String(err) };
  }
}

// Baked into every shipped binary — installed clients keep calling it forever, so this stays on
// the brand-owned domain, not the fleet's internal one. Mirrors catalog.ts's/targets.ts's DEFAULT_URL.
const DEFAULT_RELEASE_URL = process.env.LOADKIT_RUNNER_RELEASE_URL ?? 'https://api.getloadkit.com/api/v1/runner-release';
const RELEASE_TIMEOUT_MS = 4000;

/** Fetch the live runner-release feed. Throws on non-200, timeout, or a malformed body —
 *  ensureRunner turns any throw into ok:false.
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
  return { version: b.version, artifacts: b.artifacts as RunnerArtifact[] };
}
