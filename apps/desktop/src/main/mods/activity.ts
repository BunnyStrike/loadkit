import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { win32 } from 'node:path';
import type { ModInstallation } from './installation';
export type Activity = 'idle' | 'running' | 'unknown';
export interface ObservedGameProcess {
  executable: string | null;
  command: string[];
  cwd?: string;
}
export function classifyGameProcesses(
  install: ModInstallation,
  processes: ObservedGameProcess[],
  platform: NodeJS.Platform,
): Activity {
  const windows = platform === 'win32';
  const normalize = (s: string) => (windows ? win32.normalize(s).toLowerCase() : s);
  const root = normalize(install.canonicalRoot),
    separator = windows ? '\\' : '/';
  for (const p of processes) {
    if (p.executable && normalize(p.executable).startsWith(root + separator)) return 'running';
    if (p.command.some((arg) => normalize(arg).startsWith(root + separator))) return 'running';
    const engine = p.command.some((arg) =>
      /(?:^|[\\/])(hl(?:_linux|\.exe)?|wine(?:64)?-preloader)$/i.test(arg),
    );
    if (engine && (!p.executable || !p.cwd)) return 'unknown';
    if (engine && p.cwd && normalize(p.cwd) === root) return 'running';
  }
  return 'idle';
}
export function possibleGameProcess(install: ModInstallation, command: string[]): boolean {
  return command.some(
    (arg) =>
      arg.startsWith(install.canonicalRoot + '/') ||
      /(?:^|[\\/])(hl(?:_linux|\.exe)?|wine(?:64)?(?:-preloader)?)$/i.test(arg),
  );
}
export function windowsProcessActivity(install: ModInstallation, stdout: string): Activity {
  try {
    const parsed: unknown = JSON.parse(stdout.trim() || '[]');
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const processes: ObservedGameProcess[] = [];
    for (const row of rows) {
      if (!row || typeof row.ExecutablePath !== 'string' || !row.ExecutablePath) return 'unknown';
      processes.push({ executable: row.ExecutablePath, command: [] });
    }
    return classifyGameProcesses(install, processes, 'win32');
  } catch {
    return 'unknown';
  }
}
/** A failed/incomplete process observation must never authorize a write. */
export async function inspectGameActivity(install: ModInstallation): Promise<Activity> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await promisify(execFile)(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '@(Get-CimInstance Win32_Process -Filter "Name = \'hl.exe\'" -ErrorAction Stop | Select-Object ExecutablePath) | ConvertTo-Json -Compress',
        ],
        { timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true },
      );
      return windowsProcessActivity(install, stdout);
    }
    if (process.platform !== 'linux') return 'unknown';
    const list: ObservedGameProcess[] = [];
    for (const pid of (await readdir('/proc')).filter((p) => /^\d+$/.test(p))) {
      try {
        const command = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0').filter(Boolean);
        if (!command.length || !possibleGameProcess(install, command)) continue;
        const executable = await readlink(`/proc/${pid}/exe`),
          cwd = await readlink(`/proc/${pid}/cwd`);
        list.push({ executable, command, cwd });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && (e as NodeJS.ErrnoException).code !== 'ESRCH')
          return 'unknown';
      }
    }
    return classifyGameProcesses(install, list, 'linux');
  } catch {
    return 'unknown';
  }
}
/** Shared by mod transactions, legacy recipes and Loadkit's base-game Play entry point. */
export function createModLease(inspect: (install: ModInstallation) => Promise<Activity>) {
  const held = new Set<string>();
  return async function withLease<T>(
    install: ModInstallation,
    operation: () => Promise<T>,
    checkIdle = true,
  ): Promise<T> {
    if (held.has(install.id)) throw new Error('Another operation is using this Half-Life installation');
    held.add(install.id);
    try {
      const activity = checkIdle ? await inspect(install) : 'idle';
      if (activity !== 'idle')
        throw new Error(
          activity === 'running'
            ? 'Close Half-Life before changing its mods'
            : 'Cannot confirm Half-Life is closed',
        );
      return await operation();
    } finally {
      held.delete(install.id);
    }
  };
}
