import {
  observeSteamProton,
  type ProtonBinding,
  type SteamProtonContext,
  type SteamProtonObservation,
} from './steam-proton';
import type { ChildProcess } from 'node:child_process';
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
/** Binds only what decides whether a mod runs: the archive, the x86 engine + Half-Life build
 *  (WindowsModEvidence) and the official Proton line. Steam client, launcher and Proton point-release
 *  details are recorded for reference but do not gate Play, so routine Steam updates keep it working. */
export interface SteamModEvidence extends WindowsModEvidence {
  binding: ProtonBinding;
  recorded?: Partial<
    Pick<
      SteamProtonObservation,
      'toolBuildId' | 'toolVersion' | 'protonSha256' | 'toolManifestSha256' | 'launcherSha256' | 'clientManifestSha256' | 'gameDepotsSha256'
    >
  > & { observedAt?: string; device?: string; notes?: string };
}
// Entries are added only after a recorded in-game run on that device.
const STEAM_EVIDENCE: readonly SteamModEvidence[] = [
  {
    // James's Steam Machine, 2026-10-22: Loadkit installed the RTSL release and launched
    // `steam -applaunch 70 -game Hunger`; Proton ran `hl.exe -steam -game Hunger` with
    // Hunger/cl_dlls/client.dll loaded, and James saw They Hunger's own menu on the TV.
    evidenceId: 'steamos-proton11-hl15961492-2026-10-22',
    releaseSha256: '1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1',
    engineSha256: 'be7c061a2d36a3517c98412a06642f98985ab746e3d65c8d105d25b6ac77369c',
    buildId: '15961492',
    binding: { name: 'proton_11', appId: '4628710' },
    recorded: {
      observedAt: '2026-10-22',
      device: 'Steam Machine, SteamOS 3.9.2 (20260925.101), Game Mode',
      toolBuildId: '25833067',
      toolVersion: '1791559474 proton-11.0-2e-x86_64',
      protonSha256: 'a4f94c208355639c87877ba63e8faf1f26d8c0731db04f722dee66cdfcfbf478',
      toolManifestSha256: 'bb81d44a687cc6f4ea7ae05fa9f0502f35c48e462051809dce3b2a58492e3498',
      launcherSha256: '8a6fc7b5f7c4dd5d761dfbdf746164804dcdfa0b88ba74d0f0f3ebad17fe207c',
      clientManifestSha256: '780528a1216bcb7c951e8da473e8447c076a66abc5c1d60ce225f5675dd916ca',
      gameDepotsSha256: '9f7773c213e399a84710f329a1a437c8acbceb0832290a005b4ae38ac55a4320',
      notes:
        'Menu, new game, save, load and exit all worked (2026-10-23). Launched at 1440x1080 because the 4:3 menu is cropped at 16:9. Keyboard and mouse only: no controller movement in this mod. Steam Deck shares this route but has not been tried.',
    },
  },
];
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
        windowsRoute(install, release, engine, [e]).supported,
    );
    if (!record)
      return {
        supported: false,
        reason: `This Steam, Proton and Half-Life combination has not been verified for ${release.title}.`,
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
    return { supported: false, reason: `${release.title} is not supported on this system yet.` };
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
const ASPECT = { '4:3': [4, 3], '16:10': [16, 10], '16:9': [16, 9] } as const;
/** The release's launch mode for this screen: the largest of its aspect that fits (portrait and
 *  ultrawide included), at most `maxHeight` and at least 480 tall, even dimensions. An unknown
 *  screen gets 800 tall, which fits every supported device. */
export function modDisplayMode(
  release: Pick<ModRelease, 'display'>,
  screen: { width: number; height: number } | null,
): { width: number; height: number } | undefined {
  if (!release.display) return undefined;
  const [w, h] = ASPECT[release.display.aspect];
  const usable = screen && screen.width > 0 && screen.height > 0;
  const fit = Math.max(480, Math.min(release.display.maxHeight, usable ? Math.min(screen.height, Math.floor((screen.width * h) / w)) : 800));
  const height = fit - (fit % 2);
  return { width: Math.floor((height * w) / h / 2) * 2, height };
}
/** Only on the Steam/Proton route, where Loadkit also restores the base game's saved mode afterwards. */
function displayArgs(mode: { width: number; height: number } | undefined): string[] {
  return mode ? ['-w', String(mode.width), '-h', String(mode.height)] : [];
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
    /** The release's own launch arguments (the Steam route adds Steam's before them). */
    launchArgs: readonly string[];
    /** Launch display mode (see modDisplayMode). */
    display?: { width: number; height: number };
  },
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
    let args = [...deps.launchArgs];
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
      args = ['-applaunch', '70', ...deps.launchArgs, ...displayArgs(deps.display)];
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
        resolve({ ok: false, notStarted: true, reason: 'The mod could not start.' }),
      );
      child.once('spawn', () => resolve({ ok: true }));
    });
  } catch {
    return { ok: false, notStarted: true, reason: 'The Half-Life engine could not be started.' };
  }
}
