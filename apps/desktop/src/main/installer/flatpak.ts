import type { InstallResult } from '../../shared/types';
import type { InstallProgress, StreamProc, Runner, RunnerDeps, RunnerTarget } from './types';
import { parseFlatpakProgress } from './progress';

type Run = (cmd: string, args: string[]) => { status: number | null };
type Spawn = (cmd: string, args: string[], opts: object) => unknown;

// Guards against argument injection: a flatpak id that starts with `-` (or contains
// shell-hostile characters) could be smuggled in as a flag to the `flatpak` CLI. A valid
// reverse-DNS flatpak id can only ever contain these characters and can't start with `-`.
export function assertFlatpakId(id: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(id)) throw new Error(`invalid flatpak id: ${id}`);
}

export function isFlatpakInstalled(id: string, run: Run): boolean {
  assertFlatpakId(id);
  return run('flatpak', ['info', '--', id]).status === 0;
}

export function installFlatpak(
  id: string,
  spawnStream: (cmd: string, args: string[]) => StreamProc,
  onProgress: (p: Omit<InstallProgress, 'id'>) => void,
): Promise<InstallResult> {
  assertFlatpakId(id);
  return new Promise((resolve) => {
    const proc = spawnStream('flatpak', ['install', '--user', '-y', 'flathub', '--', id]);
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
  assertFlatpakId(id);
  const r = run('flatpak', ['uninstall', '--user', '-y', '--', id]);
  return r.status === 0 ? { ok: true } : { ok: false, error: `flatpak uninstall exited ${r.status}` };
}

export function updateFlatpak(id: string, run: Run): InstallResult {
  assertFlatpakId(id);
  const r = run('flatpak', ['update', '--user', '-y', '--', id]);
  return r.status === 0 ? { ok: true } : { ok: false, error: `flatpak update exited ${r.status}` };
}

export function runFlatpak(id: string, spawn: Spawn): void {
  assertFlatpakId(id);
  const child = spawn('flatpak', ['run', '--', id], { detached: true, stdio: 'ignore' });
  if (child && typeof (child as { on?: unknown }).on === 'function') {
    (child as { on: (e: string, cb: (err: unknown) => void) => void }).on('error', (err) => {
      console.error('[loadkit] flatpak run failed', err);
    });
    (child as { unref?: () => void }).unref?.();
  }
}

// flatpak only ever needs one value — the id — so every verb just reads `target.installSource`
// and ignores the rest of RunnerTarget (sha256/launchTarget don't apply to a package manager).
export const flatpakRunner: Runner = {
  platforms: ['linux'],
  isInstalled(target: RunnerTarget, deps: RunnerDeps): boolean {
    return isFlatpakInstalled(target.installSource, deps.run);
  },
  install(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return installFlatpak(target.installSource, deps.spawnStream, deps.onProgress);
  },
  uninstall(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    return Promise.resolve(uninstallFlatpak(target.installSource, deps.run));
  },
  update(target: RunnerTarget, deps: RunnerDeps): Promise<InstallResult> {
    // Not `async`: assertFlatpakId (inside updateFlatpak) must throw synchronously on a
    // bad id, same as uninstall — an async fn would turn that into a rejected promise instead.
    return Promise.resolve(updateFlatpak(target.installSource, deps.run));
  },
  launch(target: RunnerTarget, deps: RunnerDeps): void {
    runFlatpak(target.installSource, deps.spawn);
  },
};
