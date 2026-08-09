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

// Guards against RCE via a malicious/tampered download: we only ever chmod +x a file whose
// sha256 we verified, and we refuse plain-http URLs (which are trivially MITM'd) up front.
export async function downloadAppImage(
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
  try {
    const res = await deps.fetch(url);
    if (!res.ok) { deps.remove(path); return { ok: false, error: `download failed (${res.status})` }; }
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
    // Clear any stale bytes (a prior partial/failed download, or a reinstall) before writing —
    // otherwise fresh bytes get appended to old ones and the sha256 (which only hashes the new
    // chunks) can still "verify" content that's actually stale+new concatenated.
    deps.remove(path);
    const hasher = deps.createHash();
    let received = 0;
    for await (const c of res.body) {
      deps.writeChunk(path, c);
      hasher.update(c);
      received += c.length;
      onProgress({ phase: 'download', percent: bytePercent(received, res.contentLength ?? 0), line: `${received} bytes` });
    }
    const digest = hasher.digest();
    if (digest.toLowerCase() !== expectedSha256.toLowerCase()) {
      deps.remove(path);
      return { ok: false, error: 'sha256 mismatch' };
    }
    deps.chmod(path, 0o755);
    return { ok: true };
  } catch (err) {
    deps.remove(path);
    return { ok: false, error: String(err) };
  }
}

// AppImage has no version concept, so "update" means: re-download, verify sha256, replace.
// Unlike downloadAppImage (a fresh install — nothing at `path` yet worth protecting), `path`
// here may hold a WORKING installed AppImage. downloadAppImage's own strategy (clear `path`
// then stream fresh bytes into it) would destroy that working install the moment a mismatched
// or failed download starts, before verification ever runs. So this buffers the downloaded
// bytes in memory and verifies the *complete* download BEFORE touching `path` at all — on any
// failure (network, non-https, sha256 mismatch), `path` is never read, removed, or written.
export async function updateAppImage(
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
    const hasher = deps.createHash();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for await (const c of res.body) {
      chunks.push(c);
      hasher.update(c);
      received += c.length;
      onProgress({ phase: 'download', percent: bytePercent(received, res.contentLength ?? 0), line: `${received} bytes` });
    }
    const digest = hasher.digest();
    if (digest.toLowerCase() !== expectedSha256.toLowerCase()) {
      // Verified bytes never touched disk — `path` (the existing install, if any) is untouched.
      return { ok: false, error: 'sha256 mismatch' };
    }
    // Only now — fully downloaded AND verified — do we touch the real file.
    deps.ensureDir(dirname(path));
    deps.remove(path);
    for (const c of chunks) deps.writeChunk(path, c);
    deps.chmod(path, 0o755);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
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
