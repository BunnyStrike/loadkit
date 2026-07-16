import { join, dirname } from 'node:path';
import type { InstallResult } from '../../shared/types';
import type { InstallProgress } from './types';
import { bytePercent } from './progress';

export interface FetchResult {
  ok: boolean;
  status: number;
  contentLength: number | null;
  body: AsyncIterable<Uint8Array>;
}
export interface AppImageDeps {
  fetch: (url: string) => Promise<FetchResult>;
  ensureDir: (dir: string) => void;
  writeChunk: (path: string, chunk: Uint8Array) => void;
  chmod: (path: string, mode: number) => void;
  remove: (path: string) => void;
  exists: (path: string) => boolean;
}
type Spawn = (cmd: string, args: string[], opts: object) => unknown;

export function appImagePath(name: string, home: string): string {
  return join(home, 'Applications', `${name}.AppImage`);
}
export function isAppImageInstalled(path: string, exists: (p: string) => boolean): boolean {
  return exists(path);
}

export async function downloadAppImage(
  url: string,
  path: string,
  deps: AppImageDeps,
  onProgress: (p: Omit<InstallProgress, 'id'>) => void,
): Promise<InstallResult> {
  try {
    const res = await deps.fetch(url);
    if (!res.ok) { deps.remove(path); return { ok: false, error: `download failed (${res.status})` }; }
    deps.ensureDir(dirname(path));
    let received = 0;
    for await (const c of res.body) {
      deps.writeChunk(path, c);
      received += c.length;
      onProgress({ phase: 'download', percent: bytePercent(received, res.contentLength ?? 0), line: `${received} bytes` });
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
