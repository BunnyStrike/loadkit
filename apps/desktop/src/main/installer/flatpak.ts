import type { InstallResult } from '../../shared/types';
import type { InstallProgress, StreamProc } from './types';
import { parseFlatpakProgress } from './progress';

type Run = (cmd: string, args: string[]) => { status: number | null };
type Spawn = (cmd: string, args: string[], opts: object) => unknown;

export function isFlatpakInstalled(id: string, run: Run): boolean {
  return run('flatpak', ['info', id]).status === 0;
}

export function installFlatpak(
  id: string,
  spawnStream: (cmd: string, args: string[]) => StreamProc,
  onProgress: (p: Omit<InstallProgress, 'id'>) => void,
): Promise<InstallResult> {
  return new Promise((resolve) => {
    const proc = spawnStream('flatpak', ['install', '--user', '-y', 'flathub', id]);
    proc.onStdout((chunk) => {
      const pct = parseFlatpakProgress(chunk);
      if (pct !== null) onProgress({ phase: 'install', percent: pct, line: chunk });
    });
    proc.onClose((code) => {
      resolve(code === 0 ? { ok: true } : { ok: false, error: `flatpak install exited ${code}` });
    });
  });
}

export function uninstallFlatpak(id: string, run: Run): InstallResult {
  const r = run('flatpak', ['uninstall', '--user', '-y', id]);
  return r.status === 0 ? { ok: true } : { ok: false, error: `flatpak uninstall exited ${r.status}` };
}

export function runFlatpak(id: string, spawn: Spawn): void {
  const child = spawn('flatpak', ['run', id], { detached: true, stdio: 'ignore' });
  if (child && typeof (child as { on?: unknown }).on === 'function') {
    (child as { on: (e: string, cb: (err: unknown) => void) => void }).on('error', (err) => {
      console.error('[loadkit] flatpak run failed', err);
    });
    (child as { unref?: () => void }).unref?.();
  }
}
