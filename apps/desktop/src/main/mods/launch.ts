import {
  observeSteamProton,
  type ProtonBinding,
  type SteamProtonContext,
  type SteamProtonObservation,
} from './steam-proton';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { ModRelease } from '../../shared/mods';
import { digest, regularBytes } from '../apply/mod-files';
import { revalidateInstallation, type ModInstallation } from './installation';
export type ModRouteStatus =
  | { supported: false; reason: string }
  | {
      supported: true;
      evidenceId: string;
      engineSha256: string;
      kind: 'windows-goldsrc';
    }
  | {
      supported: true;
      evidenceId: string;
      engineSha256: string;
      kind: 'steam-proton';
      context: SteamProtonContext;
      observed: SteamProtonObservation;
    };
export interface WindowsModEvidence {
  releaseSha256: string;
  engineSha256: string;
  buildId: string;
  evidenceId: string;
}
// Add entries only after the recorded gameplay, save/load, process and removal qualification gate.
const WINDOWS_EVIDENCE: readonly WindowsModEvidence[] = [];
export interface SteamModEvidence extends WindowsModEvidence {
  binding: ProtonBinding;
  toolBuildId: string;
  toolVersion: string;
  protonSha256: string;
  toolManifestSha256: string;
  launcherSha256: string;
  clientManifestSha256: string;
  gameDepotsSha256: string;
}
// Empty until native Steam argument transport, running-client identity and gameplay are qualified.
const STEAM_EVIDENCE: readonly SteamModEvidence[] = [];
export async function inspectSteamModRoute(
  install: ModInstallation,
  release: ModRelease,
  context: SteamProtonContext,
  evidence: readonly SteamModEvidence[] = STEAM_EVIDENCE,
): Promise<ModRouteStatus> {
  try {
    const bindings = [...new Map(evidence.map((e) => [JSON.stringify(e.binding), e.binding])).values()];
    const observed = await observeSteamProton(install, context, bindings);
    const engine = await regularBytes(join(install.canonicalRoot, 'hl.exe'), 128 * 1024 * 1024);
    const record = evidence.find(
      (e) =>
        e.binding.name === observed.selection &&
        e.binding.appId === observed.toolAppId &&
        e.gameDepotsSha256 === observed.gameDepotsSha256 &&
        e.toolBuildId === observed.toolBuildId &&
        e.toolVersion === observed.toolVersion &&
        e.protonSha256 === observed.protonSha256 &&
        e.toolManifestSha256 === observed.toolManifestSha256 &&
        e.launcherSha256 === observed.launcherSha256 &&
        e.clientManifestSha256 === observed.clientManifestSha256 &&
        windowsRoute(install, release, engine, [e]).supported,
    );
    if (!record)
      return {
        supported: false,
        reason: 'This Steam, Proton and Half-Life combination has not been verified for They Hunger.',
      };
    return {
      supported: true,
      kind: 'steam-proton',
      evidenceId: record.evidenceId,
      engineSha256: record.engineSha256,
      context,
      observed,
    };
  } catch (error) {
    return {
      supported: false,
      reason:
        error instanceof Error && !(error as NodeJS.ErrnoException).code
          ? error.message
          : 'Steam compatibility files could not be verified. Check the Steam installation and connected libraries.',
    };
  }
}

export function windowsRoute(
  install: ModInstallation,
  release: ModRelease,
  engine: Buffer,
  evidence: readonly WindowsModEvidence[],
): ModRouteStatus {
  const pe = engine.length >= 64 ? engine.readUInt32LE(0x3c) : 0;
  const x86 =
    engine.length >= pe + 24 &&
    engine.toString('ascii', 0, 2) === 'MZ' &&
    engine.toString('ascii', pe, pe + 4) === 'PE\0\0' &&
    engine.readUInt16LE(pe + 4) === 0x14c;
  const engineSha256 = digest(engine);
  const verified =
    x86 &&
    evidence.find(
      (e) =>
        e.releaseSha256 === release.archive.sha256 &&
        e.engineSha256 === engineSha256 &&
        e.buildId === install.buildId &&
        e.evidenceId,
    );
  return verified
    ? { supported: true, kind: 'windows-goldsrc', engineSha256, evidenceId: verified.evidenceId }
    : {
        supported: false,
        reason:
          'Windows support is awaiting gameplay and safe launch verification for this Half-Life version.',
      };
}
/** Host bitness cannot prove that an engine accepts this release's x86 game DLLs. */
export async function inspectModRoute(
  install: ModInstallation,
  release: ModRelease,
  platform: NodeJS.Platform = process.platform,
): Promise<ModRouteStatus> {
  if (platform === 'darwin')
    return {
      supported: false,
      reason: 'This release uses Windows game libraries. A compatible Mac version has not been verified.',
    };
  if (platform === 'linux')
    return {
      supported: false,
      reason:
        'SteamOS support is awaiting a verified Windows Half-Life installation and Steam compatibility setup.',
    };
  if (platform !== 'win32')
    return { supported: false, reason: 'They Hunger is not supported on this system yet.' };
  try {
    await revalidateInstallation(install);
    return windowsRoute(
      install,
      release,
      await regularBytes(join(install.canonicalRoot, 'hl.exe'), 128 * 1024 * 1024),
      WINDOWS_EVIDENCE,
    );
  } catch {
    return { supported: false, reason: 'The Windows Half-Life engine could not be verified.' };
  }
}
export async function launchQualifiedMod(
  install: ModInstallation,
  route: Extract<ModRouteStatus, { supported: true }>,
  deps: {
    platform: NodeJS.Platform;
    arch?: NodeJS.Architecture;
    spawn: (
      command: string,
      args: string[],
      options: { cwd: string; shell: false; stdio: 'ignore' },
    ) => ChildProcess;
  } = { platform: process.platform, spawn },
): Promise<{ ok: boolean; reason?: string; notStarted?: boolean }> {
  try {
    if (
      (deps.platform !== 'win32' || route.kind !== 'windows-goldsrc') &&
      (deps.platform !== 'linux' || (deps.arch ?? process.arch) !== 'x64' || route.kind !== 'steam-proton')
    )
      return { ok: false, notStarted: true, reason: 'This launch route is not available on this system.' };
    await revalidateInstallation(install);
    const executable = join(install.canonicalRoot, 'hl.exe');
    let command = executable;
    let args = ['-game', 'Hunger'];
    if (route.kind === 'steam-proton') {
      const current = await observeSteamProton(install, route.context, [
        { name: route.observed.selection, appId: route.observed.toolAppId },
      ]);
      if (JSON.stringify(current) !== JSON.stringify(route.observed))
        return {
          ok: false,
          notStarted: true,
          reason: 'Steam compatibility settings changed. Refresh before playing.',
        };
      command = current.launcherPath;
      args = ['-applaunch', '70', '-game', 'Hunger'];
    }
    // Steam observation awaits disk reads; reject a game update that happened during them.
    await revalidateInstallation(install);
    if (digest(await regularBytes(executable, 128 * 1024 * 1024)) !== route.engineSha256)
      return {
        ok: false,
        notStarted: true,
        reason: 'Half-Life changed. Refresh the mod information before playing.',
      };
    return await new Promise<{ ok: boolean; reason?: string; notStarted?: boolean }>((resolve) => {
      const child = deps.spawn(command, args, {
        cwd: install.canonicalRoot,
        shell: false,
        stdio: 'ignore',
      });
      child.once('error', () =>
        resolve({ ok: false, notStarted: true, reason: 'They Hunger could not start.' }),
      );
      child.once('spawn', () => resolve({ ok: true }));
    });
  } catch {
    return { ok: false, notStarted: true, reason: 'The Half-Life engine could not be started.' };
  }
}
