import { join, dirname, resolve, sep } from 'node:path';
import type { InstallResult } from '../../shared/types';
import type { InstallProgress, Runner, RunnerDeps } from './types';
import { NotImplementedError } from './types';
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

// NOTE on `src`: for appImageRunner, `src` is the app's catalog `name` (not a URL, not a
// path) — the same value `RunnerDeps.home` is documented to combine with ("resolve
// ~/Applications paths"). `launch` needs exactly that one value, so it delegates cleanly.
//
// isInstalled/install/uninstall/update do NOT: isInstalled/uninstall additionally need an
// `exists`/`remove` function that RunnerDeps doesn't declare, and install/update need a
// download URL *and* a sha256 — two more entry-specific values with no channel to travel
// through, since `src` is already spent on the app name and RunnerDeps carries only host
// capabilities (run/spawnStream/spawn/home/onProgress), not per-entry data. Wiring these
// requires a decision that's out of this task's scope (extend RunnerDeps? change what `src`
// means per verb?) — left as NotImplementedError stubs. See task-2-report.md.
export const appImageRunner: Runner = {
  platforms: ['linux'],
  isInstalled(src: string, deps: RunnerDeps): boolean {
    throw new NotImplementedError('appimage isInstalled');
  },
  async install(src: string, deps: RunnerDeps): Promise<InstallResult> {
    throw new NotImplementedError('appimage install');
  },
  async uninstall(src: string, deps: RunnerDeps): Promise<InstallResult> {
    throw new NotImplementedError('appimage uninstall');
  },
  async update(src: string, deps: RunnerDeps): Promise<InstallResult> {
    throw new NotImplementedError('appimage update');
  },
  launch(src: string, deps: RunnerDeps): void {
    runAppImage(appImagePath(src, deps.home), deps.spawn);
  },
};
