// @vitest-environment node
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ensureManagedUmuRuntime, extractLauncherFromTar, managedUmuEnvironment } from './umu';

const dirs: string[] = [];
type RuntimeDependencies = Parameters<typeof ensureManagedUmuRuntime>[0];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

function tarFile(name: string, body: Buffer) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 'utf8');
  header.write(body.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  header[156] = '0'.charCodeAt(0);
  return Buffer.concat([header, body, Buffer.alloc(Math.ceil(body.length / 512) * 512 - body.length), Buffer.alloc(1024)]);
}

it('extracts only the pinned launcher payload from its fixed tar member', () => {
  const payload = Buffer.from('#!/usr/bin/env python3\nfixture');
  expect(extractLauncherFromTar(tarFile('umu/umu-run', payload), sha(payload))).toEqual(payload);
  expect(() => extractLauncherFromTar(tarFile('../../umu-run', payload), sha(payload))).toThrow('archive is invalid');
  expect(() => extractLauncherFromTar(tarFile('umu/umu-run', payload), '0'.repeat(64))).toThrow('archive is invalid');
});

it('passes only display/session variables plus an exact managed runtime configuration', () => {
  const env = managedUmuEnvironment({ HOME: '/home/deck', PATH: '/usr/bin', WAYLAND_DISPLAY: 'wayland-0',
    SteamGameId: '123', LOADKIT_API_TOKEN: 'secret', RANDOM_SECRET: 'nope' }, {
    dataRoot: '/state/data', cacheRoot: '/state/cache', protonPath: '/state/proton',
    prefixPath: '/games/Game.prefix', storageRoot: '/games', gameId: '42',
  });
  expect(env).toMatchObject({ HOME: '/home/deck', WAYLAND_DISPLAY: 'wayland-0', SteamGameId: '123',
    XDG_DATA_HOME: '/state/data', XDG_CACHE_HOME: '/state/cache', PROTONPATH: '/state/proton',
    WINEPREFIX: '/games/Game.prefix', STORE: 'gog', UMU_RUNTIME_UPDATE: '0', STEAM_COMPAT_LIBRARY_PATHS: '/games' });
  expect(env.LOADKIT_API_TOKEN).toBeUndefined();
  expect(env.RANDOM_SECRET).toBeUndefined();
});

it('selects the Epic store and app name for Epic jobs only', () => {
  const env = managedUmuEnvironment({ HOME: '/home/deck' }, { dataRoot: '/state/data', cacheRoot: '/state/cache', protonPath: '/state/proton',
    prefixPath: '/games/Game.prefix', storageRoot: '/games', gameId: 'dc9d2e595d0e4650b35d659f90d41059', store: 'epic' });
  expect(env).toMatchObject({ STORE: 'egs', LOADKIT_EPIC_APP_NAME: 'dc9d2e595d0e4650b35d659f90d41059' });
  expect(env.LOADKIT_GOG_GAME_ID).toBeUndefined();
});

it('streams and verifies pinned artifacts, extracts atomically, and creates an owned per-game prefix', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-umu-'))); dirs.push(root);
  const launcher = Buffer.from('#!/usr/bin/env python3\nlauncher');
  const launcherArchive = tarFile('umu/umu-run', launcher);
  const protonArchive = Buffer.from('fixture proton archive');
  const proton = Buffer.from('#!/usr/bin/env python3\nproton');
  const artifacts = {
    launcher: { version: 'test', url: 'https://example.test/umu.tar', size: launcherArchive.length,
      archiveSha256: sha(launcherArchive), executableSha256: sha(launcher) },
    proton: { version: 'test', directory: 'Test-Proton', url: 'https://example.test/proton.tar.gz', size: protonArchive.length,
      archiveSha256: sha(protonArchive), executableSha256: sha(proton) },
  };
  const bodies = new Map([[artifacts.launcher.url, launcherArchive], [artifacts.proton.url, protonArchive]]);
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
  const progress = vi.fn();
  const dependencies: RuntimeDependencies = {
    root, env: { HOME: '/home/deck', PATH: '/usr/bin', LOADKIT_SECRET: 'hidden' }, artifacts,
    fetch: async url => {
      const body = bodies.get(url)!;
      return { ok: true, status: 200, contentLength: body.length, url,
        body: (async function* () { yield body.subarray(0, 3); yield body.subarray(3); })() };
    },
    extractProton: async (_archive, destination) => {
      const extracted = join(destination, artifacts.proton.directory);
      await mkdir(extracted); await writeFile(join(extracted, 'proton'), proton); await chmod(join(extracted, 'proton'), 0o700);
    },
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      const listeners = new Map<string, (value: unknown) => void>();
      const child = { pid: 10, once: (event: string, cb: (value: unknown) => void) => { listeners.set(event, cb); if (event === 'exit') queueMicrotask(async () => {
        await mkdir(String((options.env as NodeJS.ProcessEnv).WINEPREFIX), { recursive: true }); cb(0);
      }); return child; }, kill: vi.fn(() => true) };
      return child as never;
    },
  };
  const runtime = await ensureManagedUmuRuntime(dependencies, new AbortController().signal, progress);
  expect(await readFile(runtime.launcherPath)).toEqual(launcher);
  expect(await readFile(join(runtime.protonPath, 'proton'))).toEqual(proton);
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ stage: 'proton', totalBytes: protonArchive.length }));

  const storageRoot = join(root, 'Games'), installDir = join(storageRoot, 'Fixture');
  await mkdir(installDir, { recursive: true });
  const prefixPath = `${installDir}.loadkit-prefix`;
  await runtime.preparePrefix({ jobId: crypto.randomUUID(), gameId: '42', installDir, storageRoot,
    prefixPath, signal: new AbortController().signal });
  expect((await stat(prefixPath)).isDirectory()).toBe(true);
  expect(calls[0]).toMatchObject({ command: runtime.launcherPath, args: [''], options: { cwd: installDir, shell: false } });
  expect((calls[0].options.env as NodeJS.ProcessEnv).LOADKIT_SECRET).toBeUndefined();

  const foreignInstall = join(storageRoot, 'Foreign'), foreignPrefix = `${foreignInstall}.loadkit-prefix`;
  await mkdir(foreignInstall); await mkdir(foreignPrefix);
  await expect(runtime.preparePrefix({ jobId: crypto.randomUUID(), gameId: '99', installDir: foreignInstall, storageRoot,
    prefixPath: foreignPrefix, signal: new AbortController().signal })).rejects.toThrow('belongs to another installation');

  await rm(join(runtime.protonPath, '.loadkit-runtime.json'));
  await expect(ensureManagedUmuRuntime(dependencies, new AbortController().signal)).rejects.toThrow('belongs to another application');
});

it('never publishes an artifact whose streamed bytes fail the pinned hash', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-umu-bad-'))); dirs.push(root);
  const body = Buffer.from('corrupt');
  await expect(ensureManagedUmuRuntime({
    root, env: {}, artifacts: {
      launcher: { version: 'bad', url: 'https://example.test/umu.tar', size: body.length,
        archiveSha256: '0'.repeat(64), executableSha256: '0'.repeat(64) },
      proton: { version: 'bad', directory: 'Bad-Proton', url: 'https://example.test/proton.tar', size: 1,
        archiveSha256: '0'.repeat(64), executableSha256: '0'.repeat(64) },
    },
    fetch: async url => ({ ok: true, status: 200, contentLength: body.length, url,
      body: (async function* () { yield body; })() }),
    extractProton: async () => {}, spawn: vi.fn() as never,
  }, new AbortController().signal)).rejects.toThrow('could not be verified');
  await expect(stat(join(root, 'downloads', 'umu-launcher-bad.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('filters credential-shaped Steam variables while retaining session paths', () => {
  const env = managedUmuEnvironment({ STEAM_API_KEY: 'secret', STEAM_WEB_API_KEY: 'secret', STEAM_ACCESS_TOKEN: 'secret',
    SteamPassword: 'secret', STEAM_COMPAT_CLIENT_INSTALL_PATH: '/steam', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/bus' },
  { dataRoot: '/data', cacheRoot: '/cache', protonPath: '/proton', prefixPath: '/prefix', storageRoot: '/games', gameId: '1' });
  expect(JSON.stringify(env)).not.toContain('secret');
  expect(env.STEAM_COMPAT_CLIENT_INSTALL_PATH).toBe('/steam');
  expect(env.DBUS_SESSION_BUS_ADDRESS).toBe('unix:path=/bus');
});

it('passes cancellation into pending fetch and does not fetch for a pre-aborted request', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-umu-cancel-'))); dirs.push(root);
  const fetch = vi.fn((_url: string, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('canceled')), { once: true });
  }));
  const controller = new AbortController(), d = { root, env: {}, fetch, spawn: vi.fn() as never };
  const result = ensureManagedUmuRuntime(d, controller.signal); const rejection = expect(result).rejects.toThrow('canceled');
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled()); controller.abort(); await rejection;
  const before = fetch.mock.calls.length;
  await expect(ensureManagedUmuRuntime(d, controller.signal)).rejects.toThrow(); expect(fetch).toHaveBeenCalledTimes(before);
});
