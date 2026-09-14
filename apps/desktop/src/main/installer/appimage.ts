import { join, dirname, resolve, sep } from 'node:path';
import type { InstallResult } from '../../shared/types';
import type { InstallProgress, Runner, RunnerDeps, RunnerTarget } from './types';
import { bytePercent } from './progress';

export interface FetchResult {
  ok: boolean;
  status: number;
  contentLength: number | null;
  body: AsyncIterable<Uint8Array>;
  url: string;
}
export interface AppImageDeps {
  fetch: (url: string) => Promise<FetchResult>;
  ensureDir: (dir: string) => void;
  writeChunk: (path: string, chunk: Uint8Array) => void;
  chmod: (path: string, mode: number) => void;
  remove: (path: string) => void;
  exists: (path: string) => boolean;
  createHash: () => { update(chunk: Uint8Array): void; digest(): string };
  // Publishes a verified download over a possibly-already-installed file. `rename` within
  // the same directory is atomic on Linux and macOS: `path` is always either the untouched
  // old file or the fully-written new one, never a partial write from an interrupted copy.
  rename: (from: string, to: string) => void;
}
type Spawn = (cmd: string, args: string[], opts: object) => unknown;

// Guards against path traversal: an app name coming from catalog data could otherwise
// escape ~/Applications (e.g. `../../etc/cron.d/x`) and overwrite an arbitrary file once
// the download is chmod +x'd. Sanitize to a safe character set, then verify containment.
export function appImagePath(name: string, home: string): string {
  const safe = name.replace(/[^A-Za-z0-9._ -]/g, '_');
  if (safe.startsWith('.') || safe.includes('..')) throw new Error(`invalid app name: ${name}`);
  const base = resolve(join(home, 'Applications'));
  const full = resolve(join(base, `${safe}.AppImage`));
  if (full !== base + sep + `${safe}.AppImage` && !full.startsWith(base + sep)) throw new Error('path escape');
  return full;
}
export function isAppImageInstalled(path: string, exists: (p: string) => boolean): boolean {
  return exists(path);
}

function tempPathFor(path: string): string {
  return `${path}.loadkit-new`;
}

// Shared by downloadAppImage (fresh install) and updateAppImage (replacing a possibly-
// WORKING install) — the two are mechanically identical: download to a temp file beside
// `path`, verify sha256, chmod +x, THEN atomically `rename` it over `path`. `path` itself is
// never read, removed, or written until the fully-verified replacement is ready to publish
// in that one atomic step. This is deliberate, not incidental: an earlier version streamed
// straight into `path` (clearing it first), which meant ANY failure partway through — a
// network drop, a non-https redirect, a sha256 mismatch, or a disk-full error mid-write —
// had already destroyed whatever was there. A failed install/update must not destroy a
// working install; only the disposable temp file is ever at risk.
async function commitAppImageDownload(
  url: string,
  path: string,
  expectedSha256: string | undefined,
  deps: AppImageDeps,
  onProgress: (p: Omit<InstallProgress, 'id'>) => void,
): Promise<InstallResult> {
  if (!expectedSha256) {
    return { ok: false, error: 'AppImage entries require a sha256 for verification' };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: 'download URL must be https' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'download URL must be https' };
  }
  const tmpPath = tempPathFor(path);
  try {
    const res = await deps.fetch(url);
    if (!res.ok) return { ok: false, error: `download failed (${res.status})` };
    try {
      if (new URL(res.url).protocol !== 'https:') {
        return { ok: false, error: 'download redirected to a non-https URL' };
      }
    } catch {
      return { ok: false, error: 'invalid final URL' };
    }
    deps.ensureDir(dirname(path));
    // Clear any stale bytes at the TEMP path (a prior partial/failed attempt) before writing
    // — otherwise fresh bytes get appended to old ones. This never touches `path` itself.
    deps.remove(tmpPath);
    const hasher = deps.createHash();
    let received = 0;
    for await (const c of res.body) {
      deps.writeChunk(tmpPath, c);
      hasher.update(c);
      received += c.length;
      onProgress({ phase: 'download', percent: bytePercent(received, res.contentLength ?? 0), line: `${received} bytes` });
    }
    const digest = hasher.digest();
    if (digest.toLowerCase() !== expectedSha256.toLowerCase()) {
      deps.remove(tmpPath); // only the temp file; `path` (any existing install) is untouched
      return { ok: false, error: 'sha256 mismatch' };
    }
    deps.chmod(tmpPath, 0o755);
    // Atomic publish: `path` flips from old → new in one step, never a partial write.
    deps.rename(tmpPath, path);
    return { ok: true };
  } catch (err) {
    // Covers a writeChunk/rename failure too (e.g. ENOSPC) — clean up the temp file, leave
    // `path` exactly as it was found.
    deps.remove(tmpPath);
    return { ok: false, error: String(err) };
  }
}

// Guards against RCE via a malicious/tampered download: we only ever chmod +x a file whose
// sha256 we verified, and we refuse plain-http URLs (which are trivially MITM'd) up front.
export function downloadAppImage(
  url: string,
  path: string,
  expectedSha256: string | undefined,
  deps: AppImageDeps,
  onProgress: (p: Omit<InstallProgress, 'id'>) => void,
): Promise<InstallResult> {
  return commitAppImageDownload(url, path, expectedSha256, deps, onProgress);
}

// AppImage has no version concept, so "update" means: re-download, verify sha256, atomically
// replace — see commitAppImageDownload. Kept as a separate export from downloadAppImage for
// call-site clarity (install vs update) even though the safety behavior is identical.
export function updateAppImage(
  url: string,
  path: string,
  expectedSha256: string | undefined,
  deps: AppImageDeps,
  onProgress: (p: Omit<InstallProgress, 'id'>) => void,
): Promise<InstallResult> {
  return commitAppImageDownload(url, path, expectedSha256, deps, onProgress);
}

export function runAppImage(path: string, spawn: Spawn): void {
  const child = spawn(path, [], { detached: true, stdio: 'ignore' });
  if (child && typeof (child as { on?: unknown }).on === 'function') {
    (child as { on: (e: string, cb: (err: unknown) => void) => void }).on('error', (err) => {
      console.error('[loadkit] AppImage launch failed', err);
    });
    (child as { unref?: () => void }).unref?.();
  }
}
export function removeAppImage(path: string, rm: (p: string) => void): void { rm(path); }

// `RunnerTarget` gives every verb what appimage genuinely needs: `target.name` (+ deps.home)
// resolves the on-disk path the same way for every verb (so install writes exactly where
// isInstalled/uninstall/launch look), `target.installSource` is the download URL, and
// `target.sha256` is the integrity check. `deps.appImage` carries the file-op capabilities
// (fetch/hash/chmod/etc) that a bare RunnerDeps didn't have room for.
export const appImageRunner: Runner = {
  platforms: ['linux'],
  isInstalled(target: RunnerTarget, deps: RunnerDeps): boolean {
    return isAppImageInstalled(appImagePath(target.name, deps.home), deps.appImage.exists);
  },
  install(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return downloadAppImage(target.installSource, appImagePath(target.name, deps.home), target.sha256, deps.appImage, deps.onProgress);
  },
  async uninstall(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    removeAppImage(appImagePath(target.name, deps.home), deps.appImage.remove);
    return { ok: true };
  },
  update(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return updateAppImage(target.installSource, appImagePath(target.name, deps.home), target.sha256, deps.appImage, deps.onProgress);
  },
  launch(target: RunnerTarget, deps: RunnerDeps): void {
    runAppImage(appImagePath(target.name, deps.home), deps.spawn);
  },
};
