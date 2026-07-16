export type { InstallPhase, InstallProgress } from '../../shared/types';
export type InstallRunner = 'web' | 'flatpak' | 'appimage' | 'winget' | 'exe' | 'dmg' | 'brew';
export class NotImplementedError extends Error {
  constructor(what: string) { super(`Not implemented: ${what} (Linux Flatpak/AppImage only this slice)`); this.name = 'NotImplementedError'; }
}
// A minimal streaming child handle (injected; production wraps child_process.spawn)
export interface StreamProc {
  onStdout(cb: (chunk: string) => void): void;
  onClose(cb: (code: number | null) => void): void;
}
