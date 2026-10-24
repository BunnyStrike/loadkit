import {
  chooseProton,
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
/** Whether this exact setup is one the release was tested on, and if not, what differs from the closest tested one. */
export type TestedSetup =
  | { tested: true; evidenceId: string }
  | { tested: false; differs: ('mod files' | 'Half-Life version' | 'Proton version')[] };
export type ModRouteStatus =
  | { supported: false; reason: string }
  | {
      supported: true;
      tested: TestedSetup;
      engineSha256: string;
      kind: 'windows-goldsrc';
    }
  | {
      supported: true;
      tested: TestedSetup;
      engineSha256: string;
      kind: 'steam-proton';
      context: SteamProtonContext;
      observed: SteamProtonObservation;
    };
/** What the setup on this device is made of, in the terms a release's `tested` entries record. `proton` is null where
 *  no Proton is involved (Windows), which no tested entry can match and which is never listed as different. */
export interface ObservedSetup {
  archiveSha256: string;
  engineSha256: string;
  baseBuildId: string;
  proton: ProtonBinding | null;
}
/** Tested never gates Play (a different Proton or Half-Life build may well work); it decides only the note shown with it. */
export function matchTestedSetup(release: Pick<ModRelease, 'tested'>, observed: ObservedSetup): TestedSetup {
  let closest: Extract<TestedSetup, { tested: false }>['differs'] | null = null;
  for (const t of observed.proton ? release.tested : []) {
    const differs: Extract<TestedSetup, { tested: false }>['differs'] = [];
    if (t.archiveSha256 !== observed.archiveSha256) differs.push('mod files');
    if (t.engineSha256 !== observed.engineSha256 || t.baseBuildId !== observed.baseBuildId) differs.push('Half-Life version');
    if (t.proton.name !== observed.proton!.name || t.proton.appId !== observed.proton!.appId) differs.push('Proton version');
    if (!differs.length) return { tested: true, evidenceId: t.evidenceId };
    if (!closest || differs.length < closest.length) closest = differs;
  }
  return { tested: false, differs: closest ?? (observed.proton ? ['mod files', 'Half-Life version', 'Proton version'] : ['mod files', 'Half-Life version']) };
}
/** Only a 32-bit Windows engine can load the mod's x86 game libraries. */
function isX86Engine(engine: Buffer): boolean {
  const pe = engine.length >= 64 ? engine.readUInt32LE(0x3c) : 0;
  return (
    engine.length >= pe + 24 &&
    engine.toString('ascii', 0, 2) === 'MZ' &&
    engine.toString('ascii', pe, pe + 4) === 'PE\0\0' &&
    engine.readUInt16LE(pe + 4) === 0x14c
  );
}
const NOT_X86 = 'Half-Life’s Windows engine could not be verified. Let Steam finish downloading the Windows version of Half-Life.';
export async function inspectSteamModRoute(
  install: ModInstallation,
  release: ModRelease,
  context: SteamProtonContext,
): Promise<ModRouteStatus> {
  try {
    const proton = await chooseProton(release, context.steamRoot);
    if (!proton)
      return {
        supported: false,
        reason: 'Half-Life uses a Steam compatibility tool Loadkit does not recognize. In Steam, choose an official Proton for Half-Life.',
      };
    const observed = await observeSteamProton(install, context, [proton]);
    const engine = await regularBytes(join(install.canonicalRoot, 'hl.exe'), 128 * 1024 * 1024);
    if (!isX86Engine(engine)) return { supported: false, reason: NOT_X86 };
    const engineSha256 = digest(engine);
    return {
      supported: true,
      kind: 'steam-proton',
      tested: matchTestedSetup(release, {
        archiveSha256: release.archive.sha256,
        engineSha256,
        baseBuildId: install.buildId ?? '',
        proton: { name: observed.selection, appId: observed.toolAppId },
      }),
      engineSha256,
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

export function windowsRoute(install: ModInstallation, release: ModRelease, engine: Buffer): ModRouteStatus {
  if (!isX86Engine(engine)) return { supported: false, reason: NOT_X86 };
  const engineSha256 = digest(engine);
  return {
    supported: true,
    kind: 'windows-goldsrc',
    engineSha256,
    tested: matchTestedSetup(release, { archiveSha256: release.archive.sha256, engineSha256, baseBuildId: install.buildId ?? '', proton: null }),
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
    return windowsRoute(install, release, await regularBytes(join(install.canonicalRoot, 'hl.exe'), 128 * 1024 * 1024));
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
/** The mode to launch in, and whether to put the base game's saved mode back afterwards (see `display.restoreAfterExit`).
 *  Only the Steam route passes a mode, so only it has anything to restore. */
export function displayPlan(
  release: Pick<ModRelease, 'display'>,
  kind: 'windows-goldsrc' | 'steam-proton',
  screen: { width: number; height: number } | null,
): { mode: { width: number; height: number } | undefined; restore: boolean } {
  const mode = modDisplayMode(release, screen);
  return { mode, restore: !!mode && kind === 'steam-proton' && !!release.display?.restoreAfterExit };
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
    /** The release's mod folder; Loadkit passes it as `-game <root>`. */
    root: string;
    /** The release's extra launch arguments, after `-game <root>` (the Steam route adds Steam's before them). */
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
    let args = ['-game', deps.root, ...deps.launchArgs];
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
      args = ['-applaunch', '70', ...args, ...displayArgs(deps.display)];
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
