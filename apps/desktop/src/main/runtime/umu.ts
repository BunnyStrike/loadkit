import { credentialVariable } from './environment';
import { GENERIC_UMU_ID, umuStore } from './community-fixes';
import { makeDirectory } from './filesystem';
import { createHash, randomUUID } from 'node:crypto';
import { spawn as spawnChild } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';

export const UMU_LAUNCHER = {
  version: '1.4.4',
  url: 'https://github.com/Open-Wine-Components/umu-launcher/releases/download/1.4.4/umu-launcher-1.4.4-zipapp.tar',
  size: 430_080,
  archiveSha256: 'eb590691841f7fad3fc3ad8fd5db4ccb87849fe7948e62b28ece7a4ee48cc851',
  executableSha256: 'd0005a58602041229cc467dab03dc0c0b9e8cce09a8145b16b7683244cf17804',
} as const;
export const UMU_PROTON = {
  version: '10.0-4',
  directory: 'UMU-Proton-10.0-4',
  url: 'https://github.com/Open-Wine-Components/umu-proton/releases/download/UMU-Proton-10.0-4/UMU-Proton-10.0-4.tar.gz',
  size: 491_237_448,
  archiveSha256: '62e99e029a18fa313e6fa63d42390918101730a940e3491c54d9d58cab887c69',
  executableSha256: 'da9bfb62b0326536c4dfdb2a145993d31e987cd46b8acf341ce05160b8775a25',
} as const;
/** Interim second Proton build (FSR 4). Not a default; delivered by the signed catalog later. */
export const GE_PROTON = {
  version: 'GE-Proton11-9',
  directory: 'GE-Proton11-9-x86_64',
  url: 'https://github.com/GloriousEggroll/proton-ge-custom/releases/download/GE-Proton11-9/GE-Proton11-9-x86_64.tar.gz',
  size: 564_697_280,
  archiveSha256: 'b2cf4a632a70ec321cdb9904fa396a2a45d4061129f9fdc89d8a27ea5ceeb9d6',
  executableSha256: '907e63fe43e8f10b2c35bce4b3c6f382f6b72254891d97ae29c52ed58508a59f',
} as const;
export const UMU_RUNTIME_PROFILE = `umu-${UMU_LAUNCHER.version}/UMU-Proton-${UMU_PROTON.version}`;
export const UMU_CONFIGURATION_HASH = createHash('sha256').update(JSON.stringify({
  launcher: UMU_LAUNCHER.archiveSha256,
  proton: UMU_PROTON.archiveSha256,
  runtimeUpdates: false,
  prefix: 'per-game',
  store: 'gog',
})).digest('hex');

export interface RuntimeProgress {
  stage: 'launcher' | 'proton';
  writtenBytes: number;
  totalBytes: number;
}
interface FetchResult {
  ok: boolean;
  status: number;
  contentLength: number | null;
  body: AsyncIterable<Uint8Array> | null;
  url: string;
}
interface Child {
  pid?: number;
  once(event: 'error' | 'exit', cb: (value: unknown) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}
export interface UmuDependencies {
  root: string;
  env: NodeJS.ProcessEnv;
  fetch(url: string, signal: AbortSignal): Promise<FetchResult>;
  spawn(command: string, args: string[], options: {
    cwd: string; env: NodeJS.ProcessEnv; detached: true; shell: false; stdio: 'ignore';
  }): Child;
  extractProton?(archive: string, destination: string, signal: AbortSignal): Promise<void>;
  dataRoots?: { dataRoot: string; cacheRoot: string };
  environmentPolicy?: { variables: string[]; prefixes: string[] };
  profile?: string;
  artifacts?: {
    launcher: { archiveRoot?: string; root?: string; entrypoint?: string; version: string; url: string; size: number; archiveSha256: string; executableSha256: string };
    proton: { entrypoint?: string; version: string; directory: string; url: string; size: number; archiveSha256: string; executableSha256: string };
  };
}

export interface ManagedUmuRuntime {
  profile: typeof UMU_RUNTIME_PROFILE;
  launcherPath: string;
  launcherSha256: string;
  protonPath: string;
  protonSha256: string;
  dataRoot: string;
  cacheRoot: string;
  preparePrefix(input: {
    jobId: string; gameId: string; installDir: string; storageRoot: string; prefixPath: string; signal: AbortSignal; store?: 'gog' | 'epic';
    /** Runner switch only: also accept this one saved marker profile, then move the marker to this runner once the prefix is verified. */
    previousProfile?: string;
  }): Promise<void>;
}

function contained(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix !== '' && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('../');
}

async function hashFile(path: string, maxBytes: number): Promise<string | null> {
  try {
    const file = await lstat(path);
    if (await realpath(path) !== path || !file.isFile() || file.isSymbolicLink() || file.size <= 0 || file.size > maxBytes) return null;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  } catch { return null; }
}

async function downloadArtifact(input: {
  url: string; size: number; sha256: string; destination: string; stage: RuntimeProgress['stage']; signal: AbortSignal;
}, d: UmuDependencies, progress?: (value: RuntimeProgress) => void) {
  if (await hashFile(input.destination, input.size) === input.sha256) return;
  const response = await d.fetch(input.url, input.signal);
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:')
    throw new Error(`The managed ${input.stage} download failed.`);
  if (response.contentLength !== null && response.contentLength !== input.size)
    throw new Error(`The managed ${input.stage} download has an unexpected size.`);
  await makeDirectory(dirname(input.destination));
  if (await realpath(dirname(input.destination)) !== dirname(input.destination)) throw new Error('The runtime download folder has changed.');
  const temp = `${input.destination}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temp, 'wx', 0o600);
    const hash = createHash('sha256');
    let written = 0;
    try {
      for await (const chunk of response.body) {
        input.signal.throwIfAborted();
        written += chunk.length;
        if (written > input.size) throw new Error(`The managed ${input.stage} download is too large.`);
        hash.update(chunk);
        await handle.write(chunk);
        progress?.({ stage: input.stage, writtenBytes: written, totalBytes: input.size });
      }
      await handle.sync();
    } finally { await handle.close(); }
    if (written !== input.size || hash.digest('hex') !== input.sha256)
      throw new Error(`The managed ${input.stage} download could not be verified.`);
    await rename(temp, input.destination);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Extract one fixed regular file from the pinned ustar archive without trusting archive paths. */
export function extractLauncherFromTar(archive: Buffer, executableSha256: string = UMU_LAUNCHER.executableSha256, member = 'umu/umu-run'): Buffer {
  let offset = 0;
  let found: Buffer | undefined;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = Number.parseInt(sizeText || '0', 8);
    const type = header[156];
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > archive.length)
      throw new Error('The managed launcher archive is invalid.');
    if (name === member) {
      if (found || (type !== 0 && type !== 48) || size > 2 * 1024 * 1024)
        throw new Error('The managed launcher archive is invalid.');
      found = Buffer.from(archive.subarray(offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (!found || createHash('sha256').update(found).digest('hex') !== executableSha256)
    throw new Error('The managed launcher archive is invalid.');
  return found;
}

async function ensureLauncher(d: UmuDependencies, archivePath: string, artifact: NonNullable<UmuDependencies['artifacts']>['launcher']) {
  const destination = join(d.root, artifact.root ?? `umu-${artifact.version}`, artifact.entrypoint ?? 'umu-run');
  if (await hashFile(destination, 2 * 1024 * 1024) === artifact.executableSha256) {
    await chmod(destination, 0o700); return destination;
  }
  const bytes = extractLauncherFromTar(await readFile(archivePath), artifact.executableSha256, `${artifact.archiveRoot ?? artifact.root ?? 'umu'}/${artifact.entrypoint ?? 'umu-run'}`);
  await makeDirectory(dirname(destination));
  if (await realpath(dirname(destination)) !== dirname(destination)) throw new Error('The launcher folder has changed.');
  const temp = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o700 });
    await rename(temp, destination);
  } finally { await rm(temp, { force: true }); }
  return destination;
}

async function ensureProton(d: UmuDependencies, archivePath: string, signal: AbortSignal,
  artifact: NonNullable<UmuDependencies['artifacts']>['proton']) {
  const destination = join(d.root, artifact.directory);
  const proton = join(destination, artifact.entrypoint ?? 'proton');
  const executableMatches = await hashFile(proton, 2 * 1024 * 1024) === artifact.executableSha256;
  const existing = await lstat(destination).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (existing) {
    try {
      if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error();
      const marker = JSON.parse(await readFile(join(destination, '.loadkit-runtime.json'), 'utf8')) as Record<string, unknown>;
      if (marker.product !== 'loadkit-managed-umu-proton' || marker.archiveSha256 !== artifact.archiveSha256) throw new Error();
    } catch {
      throw new Error('The managed Proton folder is damaged or belongs to another application.');
    }
    if (executableMatches) return destination;
    throw new Error('The managed Proton folder is damaged. Restore the selected runtime before retrying.');
  }
  const temp = join(d.root, `.extract-${randomUUID()}`);
  await mkdir(temp, { recursive: false, mode: 0o700 });
  try {
    signal.throwIfAborted();
    await (d.extractProton ?? extractProtonArchive)(archivePath, temp, signal);
    const extracted = join(temp, artifact.directory);
    if (await realpath(extracted) !== extracted || !(await lstat(extracted)).isDirectory()
      || await hashFile(join(extracted, artifact.entrypoint ?? 'proton'), 2 * 1024 * 1024) !== artifact.executableSha256)
      throw new Error('The managed Proton archive is invalid.');
    await writeFile(join(extracted, '.loadkit-runtime.json'), JSON.stringify({
      product: 'loadkit-managed-umu-proton', archiveSha256: artifact.archiveSha256,
    }), { flag: 'wx', mode: 0o600 });
    await rename(extracted, destination);
  } finally { await rm(temp, { recursive: true, force: true }); }
  return destination;
}

/** The archive is already size- and SHA-256-verified. Extraction still uses argv with no shell,
 * stays in a fresh private directory and publishes the checked root with one rename.
 */
export async function extractProtonArchive(archive: string, destination: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (process.platform !== 'linux') throw new Error('Managed Proton extraction requires Linux.');
  await new Promise<void>((resolve, reject) => {
    const child = spawnChild('/usr/bin/tar', ['-xzf', archive, '-C', destination, '--no-same-owner'],
      { detached: true, shell: false, stdio: 'ignore' });
    let settled = false;
    const done = (fn: () => void) => { if (!settled) { settled = true; signal.removeEventListener('abort', abort); fn(); } };
    const abort = () => {
      try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch { /* already gone */ }

    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.once('error', () => { if (!child.pid) done(() => reject(new Error('Managed runtime process failed.'))); });
    child.once('exit', code => done(() => code === 0 && !signal.aborted ? resolve() : reject(new Error('Managed Proton extraction failed.'))));
  });
}

const PASSTHROUGH = [
  'HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY',
  'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'PULSE_SERVER', 'PIPEWIRE_RUNTIME_DIR',
] as const;
const PREFIXES = ['STEAM', 'Steam', 'SDL_', 'GAMESCOPE', 'MANGOHUD', 'VK_', '__GL_'];
/** Every variable `managedUmuEnvironment` sets explicitly: a launch profile can never override these. */
export const REQUIRED_UMU_ENV: readonly string[] = Object.freeze([
  'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'WINEPREFIX', 'PROTONPATH', 'GAMEID', 'STORE', 'UMU_RUNTIME_UPDATE',
  'STEAM_COMPAT_LIBRARY_PATHS', 'LOADKIT_EPIC_APP_NAME', 'LOADKIT_GOG_GAME_ID',
]);
export function managedUmuEnvironment(base: NodeJS.ProcessEnv, input: {
  dataRoot: string; cacheRoot: string; protonPath: string; prefixPath: string; storageRoot: string; gameId: string; store?: 'gog' | 'epic';
  /** The game's id in the umu database. Left out, Proton applies no per-game fixes. */ umuId?: string;
}, policy: { variables: readonly string[]; prefixes: readonly string[] } = { variables: PASSTHROUGH, prefixes: PREFIXES }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of policy.variables) if (!credentialVariable(key) && base[key] !== undefined) env[key] = base[key];
  for (const key of Object.keys(base).sort()) if (policy.prefixes.some(prefix => key.startsWith(prefix)) && !credentialVariable(key) && base[key] !== undefined) env[key] = base[key];
  return { ...env,
    XDG_DATA_HOME: input.dataRoot, XDG_CACHE_HOME: input.cacheRoot,
    WINEPREFIX: input.prefixPath, PROTONPATH: input.protonPath,
    GAMEID: input.umuId ?? GENERIC_UMU_ID, STORE: umuStore(input.store), UMU_RUNTIME_UPDATE: '0',
    STEAM_COMPAT_LIBRARY_PATHS: input.storageRoot,
    ...(input.store === 'epic' ? { LOADKIT_EPIC_APP_NAME: input.gameId } : { LOADKIT_GOG_GAME_ID: input.gameId }),
  };
}

async function waitForChild(child: Child, signal: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => { if (!settled) { settled = true; signal.removeEventListener('abort', abort); fn(); } };
    const abort = () => {
      try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch { /* process may already be gone */ }

    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.once('error', () => { if (!child.pid) done(() => reject(new Error('Managed runtime process failed.'))); });
    child.once('exit', value => done(() => value === 0 && !signal.aborted ? resolve() : reject(new Error('Managed runtime setup failed.'))));
  });
}

/** Provision a fixed umu + Proton pair. The Steam runtime is installed by this pinned umu build
 * with updates disabled, while Loadkit owns the launcher, Proton archive and per-game prefix.
 */
async function provisionManagedUmuRuntime(d: UmuDependencies, signal: AbortSignal,
  progress?: (value: RuntimeProgress) => void): Promise<ManagedUmuRuntime> {
  signal.throwIfAborted();
  if (!isAbsolute(d.root)) throw new Error('Invalid managed runtime folder.');
  const artifacts = d.artifacts ?? { launcher: UMU_LAUNCHER, proton: UMU_PROTON };
  await makeDirectory(d.root);
  if (await realpath(d.root) !== d.root) throw new Error('The managed runtime folder has changed.');
  const downloads = join(d.root, 'downloads');
  const launcherArchive = join(downloads, `umu-launcher-${artifacts.launcher.version}.tar`);
  const protonArchive = join(downloads, `${artifacts.proton.directory}.tar.gz`);
  await downloadArtifact({ ...artifacts.launcher, sha256: artifacts.launcher.archiveSha256,
    destination: launcherArchive, stage: 'launcher', signal }, d, progress);
  const launcherPath = await ensureLauncher(d, launcherArchive, artifacts.launcher);
  await downloadArtifact({ ...artifacts.proton, sha256: artifacts.proton.archiveSha256,
    destination: protonArchive, stage: 'proton', signal }, d, progress);
  const protonPath = await ensureProton(d, protonArchive, signal, artifacts.proton);
  const dataRoot = d.dataRoots?.dataRoot ?? join(d.root, 'umu-data'), cacheRoot = d.dataRoots?.cacheRoot ?? join(d.root, 'umu-cache');
  await Promise.all([makeDirectory(dataRoot), makeDirectory(cacheRoot)]);
  for (const path of [dataRoot, cacheRoot]) if (await realpath(path) !== path) throw new Error('The runtime data folder has changed.');
  return {
    profile: d.profile ?? UMU_RUNTIME_PROFILE, launcherPath, launcherSha256: artifacts.launcher.executableSha256,
    protonPath, protonSha256: artifacts.proton.executableSha256, dataRoot, cacheRoot,
    async preparePrefix(input) {
      input.signal.throwIfAborted();
      if (!isAbsolute(input.installDir) || !isAbsolute(input.storageRoot) || !isAbsolute(input.prefixPath)
        || (!contained(input.storageRoot, input.installDir)) || input.prefixPath !== `${input.installDir}.loadkit-prefix`)
        throw new Error('Invalid managed prefix location.');
      if (await realpath(input.storageRoot) !== input.storageRoot || await realpath(input.installDir) !== input.installDir)
        throw new Error('The managed prefix location has changed.');
      const marker = `${input.prefixPath}.loadkit-owner.json`;
      const existing = await lstat(input.prefixPath).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      const profile = d.profile ?? UMU_RUNTIME_PROFILE;
      let moveMarker = false;
      try {
        if (await realpath(marker) !== marker || !(await lstat(marker)).isFile()) throw new Error();
        const saved = JSON.parse(await readFile(marker, 'utf8')) as Record<string, unknown>;
        if (saved.jobId !== input.jobId || saved.gameId !== input.gameId || saved.installDir !== input.installDir) throw new Error();
        if (saved.profile !== profile) {
          if (input.previousProfile === undefined || saved.profile !== input.previousProfile) throw new Error();
          moveMarker = true;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('The managed prefix belongs to another installation.');
        if (existing) throw new Error('The managed prefix belongs to another installation.');
        await writeFile(marker, JSON.stringify({ jobId: input.jobId, gameId: input.gameId,
          installDir: input.installDir, profile: d.profile ?? UMU_RUNTIME_PROFILE }), { flag: 'wx', mode: 0o600 });
      }
      if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new Error('The managed prefix location is invalid.');
      // Generic id on purpose: a game's community fix first runs when the player presses Play, so it can be turned off before that.
      const env = managedUmuEnvironment(d.env, { dataRoot, cacheRoot, protonPath,
        prefixPath: input.prefixPath, storageRoot: input.storageRoot, gameId: input.gameId, store: input.store }, d.environmentPolicy);
      input.signal.throwIfAborted();
      const child = d.spawn(launcherPath, [''], { cwd: input.installDir, env, detached: true, shell: false, stdio: 'ignore' });
      await waitForChild(child, input.signal);
      if (!(await stat(input.prefixPath)).isDirectory() || await realpath(input.prefixPath) !== input.prefixPath)
        throw new Error('The managed Proton prefix could not be verified.');
      // Last step, so any earlier failure leaves the previous runner's marker untouched. Rename replaces the entry itself.
      if (moveMarker) {
        const temporary = `${marker}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify({ jobId: input.jobId, gameId: input.gameId, installDir: input.installDir, profile }), { flag: 'wx', mode: 0o600 });
          await rename(temporary, marker);
        } finally { await rm(temporary, { force: true }); }
      }
    },
  };
}

const provisioning = new Map<string, Promise<unknown>>();
/** Serializes immutable publication for the configured selected component slot. */
export async function ensureManagedUmuRuntime(d: UmuDependencies, signal: AbortSignal,
  progress?: (value: RuntimeProgress) => void): Promise<ManagedUmuRuntime> {
  const prior = provisioning.get(d.root) ?? Promise.resolve();
  const result = prior.catch(() => {}).then(() => provisionManagedUmuRuntime(d, signal, progress));
  provisioning.set(d.root, result);
  try { return await result; } finally { if (provisioning.get(d.root) === result) provisioning.delete(d.root); }
}
