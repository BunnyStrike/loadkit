export type { InstallPhase, InstallProgress } from '../../shared/types';
import type { InstallProgress, InstallResult } from '../../shared/types';

export type InstallRunner = 'web' | 'flatpak' | 'appimage' | 'winget' | 'exe' | 'dmg' | 'brew';
export class NotImplementedError extends Error {
  constructor(what: string) { super(`Not implemented: ${what} (Linux Flatpak/AppImage only this slice)`); this.name = 'NotImplementedError'; }
}
// A minimal streaming child handle (injected; production wraps child_process.spawn)
export interface StreamProc {
  onStdout(cb: (chunk: string) => void): void;
  onClose(cb: (code: number | null) => void): void;
}

/** What a runner needs from the host. Injected so every runner is testable by asserting
 *  the command and args handed to a fake — for a package-manager runner, the command
 *  string IS the behaviour. */
export interface RunnerDeps {
  run: (cmd: string, args: string[]) => { status: number | null };
  spawnStream: (cmd: string, args: string[]) => StreamProc;
  spawn: (cmd: string, args: string[], opts: object) => unknown;
  home: string; // Used by appImage runner to resolve ~/Applications paths
  onProgress: (p: Omit<InstallProgress, 'id'>) => void;
}

/** One install mechanism. `platforms` is DATA, not a runtime `requireLinux()` check:
 *  the renderer reads it to decide whether an Install button renders at all, so
 *  "not available on macOS" is a fact known before anything is attempted rather than
 *  an error thrown and caught. One declaration serves both the guard and the UI. */
export interface Runner {
  platforms: NodeJS.Platform[];
  isInstalled(src: string, deps: RunnerDeps): boolean;
  install(src: string, deps: RunnerDeps): Promise<InstallResult>;
  uninstall(src: string, deps: RunnerDeps): Promise<InstallResult>;
  update(src: string, deps: RunnerDeps): Promise<InstallResult>;
  launch(src: string, deps: RunnerDeps, launchTarget?: string): void;
}
