import type { AppEntry, InstallResult } from '../../shared/types';
import type { InstallProgress, StreamProc } from './types';
import { NotImplementedError } from './types';
import { isFlatpakInstalled, installFlatpak, uninstallFlatpak, runFlatpak } from './flatpak';
import { appImagePath, isAppImageInstalled, downloadAppImage, runAppImage, removeAppImage } from './appimage';
import type { AppImageDeps } from './appimage';

export interface InstallerDeps {
  platform: NodeJS.Platform;
  home: string;
  run: (cmd: string, args: string[]) => { status: number | null };
  spawnStream: (cmd: string, args: string[]) => StreamProc;
  spawn: (cmd: string, args: string[], opts: object) => unknown;
  appImage: AppImageDeps;
  emit: (p: InstallProgress) => void;
}

export function createInstaller(deps: InstallerDeps) {
  const emitFor = (id: string) => (p: Omit<InstallProgress, 'id'>) => deps.emit({ id, ...p });
  const requireLinux = (what: string) => { if (deps.platform !== 'linux') throw new NotImplementedError(what); };

  return {
    isInstalled(entry: AppEntry): boolean {
      if (entry.runnerType === 'flatpak') return isFlatpakInstalled(entry.installSource ?? '', deps.run);
      if (entry.runnerType === 'appimage') return isAppImageInstalled(appImagePath(entry.name, deps.home), deps.appImage.exists);
      return false;
    },
    async install(entry: AppEntry): Promise<InstallResult> {
      if (!entry.runnerType || entry.runnerType === 'web') throw new Error(`"${entry.name}" is not installable`);
      requireLinux(`install ${entry.runnerType}`);
      if (entry.runnerType === 'flatpak') return installFlatpak(entry.installSource ?? '', deps.spawnStream, emitFor(entry.id));
      if (entry.runnerType === 'appimage') return downloadAppImage(entry.installSource ?? '', appImagePath(entry.name, deps.home), entry.sha256, deps.appImage, emitFor(entry.id));
      throw new NotImplementedError(`install ${entry.runnerType}`);
    },
    async uninstall(entry: AppEntry): Promise<InstallResult> {
      requireLinux(`uninstall ${entry.runnerType}`);
      if (entry.runnerType === 'flatpak') return uninstallFlatpak(entry.installSource ?? '', deps.run);
      if (entry.runnerType === 'appimage') { removeAppImage(appImagePath(entry.name, deps.home), deps.appImage.remove); return { ok: true }; }
      throw new NotImplementedError(`uninstall ${entry.runnerType}`);
    },
    launch(entry: AppEntry): void {
      requireLinux(`launch ${entry.runnerType}`);
      if (entry.runnerType === 'flatpak') return runFlatpak(entry.installSource ?? '', deps.spawn);
      if (entry.runnerType === 'appimage') return runAppImage(appImagePath(entry.name, deps.home), deps.spawn);
      throw new NotImplementedError(`launch ${entry.runnerType}`);
    },
  };
}
