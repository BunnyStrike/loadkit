import type { DeveloperAccessResult } from '../../../shared/types';

export interface RunBuildChild {
  once(event: 'spawn', l: () => void): unknown;
  once(event: 'error', l: (e: Error) => void): unknown;
  unref(): void;
}

export interface RunBuildDeps {
  chmod: (path: string, mode: number) => void;
  spawn: (file: string, args: string[], env: Record<string, string | undefined>) => RunBuildChild;
  env: Readonly<Record<string, string | undefined>>;
  releaseLock: () => void;
  retakeLock: () => void;
  quit: () => void;
  log: (m: string) => void;
}

/** Variables the AppImage runtime sets for the running build. The pushed build sets its own. */
const APPIMAGE_ENV = ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD'];

/** Starts a pushed AppImage in place of this Loadkit: same data folder, developer mode on, and
 *  this process quits once the new one has started. The installed build is not touched. */
export function createRunBuild(deps: RunBuildDeps) {
  return (path: string): Promise<DeveloperAccessResult> => new Promise((resolve) => {
    try { deps.chmod(path, 0o700); } catch { resolve({ ok: false, error: "Couldn't make the build runnable." }); return; }
    const env: Record<string, string | undefined> = { ...deps.env, LOADKIT_DEV_MODE: '1' };
    for (const k of APPIMAGE_ENV) delete env[k];
    // The new build must be able to take the single-instance lock as soon as it starts.
    deps.releaseLock();
    let child: RunBuildChild;
    try {
      child = deps.spawn(path, ['--dev-mode'], env);
    } catch {
      deps.retakeLock();
      resolve({ ok: false, error: "Couldn't start the build." });
      return;
    }
    child.once('error', (e) => {
      deps.log(`[developer] pushed build failed to start: ${e.message}`);
      deps.retakeLock();
      resolve({ ok: false, error: "Couldn't start the build." });
    });
    child.once('spawn', () => {
      child.unref();
      resolve({ ok: true });
      deps.quit();
    });
  });
}
