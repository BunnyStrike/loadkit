import type { InstallResult } from '../../shared/types';

type Run = (cmd: string, args: string[]) => { status: number | null };

export function detectChromeFlatpak(run: Run): boolean {
  return run('flatpak', ['info', 'com.google.Chrome']).status === 0;
}

export function installChromeFlatpak(run: Run): InstallResult {
  const install = run('flatpak', ['install', '--user', '-y', 'flathub', 'com.google.Chrome']);
  if (install.status !== 0) {
    return { ok: false, error: `flatpak install failed (status ${install.status})` };
  }
  run('flatpak', ['override', '--user', '--filesystem=/run/udev:ro', 'com.google.Chrome']);
  return { ok: true };
}
