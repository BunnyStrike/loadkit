// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile, chmod, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { nativeEnvironment } from './environment';
import { createRunnerService } from './service';
import { createProcessService } from './process';
import { NATIVE_RUNNER_RELEASE, RunnerRegistry, UMU_RUNNER_RELEASE } from './registry';
import { manifestDigest } from './manifest';
import type { InstallJob } from '../game-install/journal';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-service-'))); dirs.push(root);
  const installDir = join(root, 'Game'), runtimeRoot = join(root, 'runtime');
  await mkdir(installDir); await mkdir(runtimeRoot);
  const executable = join(installDir, 'game'), bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0); bytes.writeUInt32LE(0x0100000c, 4);
  await writeFile(executable, bytes); await chmod(executable, 0o700);
  const job = { id: randomUUID(), state: 'ready', attempt: 1, updatedAt: new Date().toISOString(),
    identity: { loadkitUserId: 'owner', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture', buildId: 'b',
      contentPlatform: 'osx', language: 'en-US', installDir, storage: { path: root, anchor: root, device: (await stat(root)).dev },
      backendRevision: 'r', runtimeProfile: NATIVE_RUNNER_RELEASE.releaseId },
    launch: { kind: 'native', executable, args: [], workingDir: installDir, confidence: 'not-launched' } } as InstallJob;
  await writeFile(join(installDir, '.loadkit-install.json'), JSON.stringify({ id: job.id, identity: job.identity }));
  const spawn = vi.fn(), fetch = vi.fn();
  const service = createRunnerService({ root: runtimeRoot, host: { os: 'macos', arch: 'arm64' }, clientVersion: '0.1.43', env: {}, spawn, fetch });
  job.selection = service.selectionFor(job.id, NATIVE_RUNNER_RELEASE);
  return { root, runtimeRoot, job, service, spawn, fetch, executable };
}
it('plans exact native selection without spawning and checks ownership and ARM content', async () => {
  const f = await fixture();
  expect((await f.service.planLaunch(f.job)).command).toBe(f.executable); expect(f.spawn).not.toHaveBeenCalled();
  await writeFile(f.executable, 'not arm'); await expect(f.service.planLaunch(f.job)).rejects.toThrow();
});
it('refuses changed digest, configuration, owner, storage and symlinked paths', async () => {
  const f = await fixture();
  for (const patch of [{ manifestDigest: 'a'.repeat(64) }, { configurationDigest: 'b'.repeat(64) }, { installationId: randomUUID() }]) {
    await expect(f.service.planLaunch({ ...f.job, selection: { ...f.job.selection!, ...patch } })).rejects.toThrow();
  }
  await expect(f.service.planLaunch({ ...f.job, identity: { ...f.job.identity, storage: { ...f.job.identity.storage, device: -1 } } })).rejects.toThrow();
  const replacement = join(f.root, 'other'); await writeFile(replacement, 'game'); await rm(f.executable); await symlink(replacement, f.executable);
  await expect(f.service.planLaunch(f.job)).rejects.toThrow();
});
it('enforces current host and client before downloads, and never consults defaults for saved selections', async () => {
  const f = await fixture();
  const registry = new RunnerRegistry([NATIVE_RUNNER_RELEASE], []);
  const make = (clientVersion: string, host = { os: 'macos' as const, arch: 'arm64' as const }) => createRunnerService({ root: f.runtimeRoot, host, clientVersion, registry, env: {}, spawn: f.spawn, fetch: f.fetch });
  expect((await make('0.1.43').planLaunch(f.job)).command).toBe(f.executable);
  await expect(make('0.1.42').ensureInstance(f.job, new AbortController().signal)).rejects.toThrow();
  await expect(createRunnerService({ root: f.runtimeRoot, host: { os: 'linux', arch: 'x64' }, clientVersion: '0.1.43', env: {}, spawn: f.spawn, fetch: f.fetch }).ensureInstance(f.job, new AbortController().signal)).rejects.toThrow();
  expect(f.fetch).not.toHaveBeenCalled();
});
it('uses installation-specific stable slots independent of final instance id', async () => {
  const f = await fixture();
  const a = f.service.selectionFor(f.job.id, UMU_RUNNER_RELEASE), b = f.service.selectionFor(randomUUID(), UMU_RUNNER_RELEASE);
  expect(a.instanceId).not.toBe(b.instanceId);
  const path = f.service.paths({ ...f.job, identity: { ...f.job.identity, runtimeProfile: UMU_RUNNER_RELEASE.releaseId }, selection: a });
  expect(f.service.paths({ ...f.job, identity: { ...f.job.identity, runtimeProfile: UMU_RUNNER_RELEASE.releaseId }, selection: { ...a, instanceId: createHash('sha256').update('observed').digest('hex') } })).toEqual(path);
  expect(f.service.paths({ ...f.job, identity: { ...f.job.identity, runtimeProfile: UMU_RUNNER_RELEASE.releaseId }, id: b.installationId, selection: b }).dataRoot).not.toBe(path.dataRoot);
  expect(path.componentRoot).toContain(manifestDigest(UMU_RUNNER_RELEASE));
});
it('filters credentials from native launch environment while preserving normal host variables', async () => {
  const f = await fixture();
  const service = createRunnerService({ root: f.runtimeRoot, host: { os: 'macos', arch: 'arm64' }, clientVersion: '0.1.43',
    env: { HOME: '/home/user', PATH: '/usr/bin', XAUTHORITY: '/display', LOADKIT_SESSION_TOKEN: 'secret', STEAM_API_KEY: 'secret', AWS_ACCESS_KEY_ID: 'secret' }, spawn: f.spawn, fetch: f.fetch });
  const plan = await service.planLaunch(f.job);
  expect(plan.env).toMatchObject({ HOME: '/home/user', PATH: '/usr/bin', XAUTHORITY: '/display' });
  expect(JSON.stringify(plan.env)).not.toContain('secret');
});
it('passes only known host variables to a native game, so secrets with ordinary names stay out', () => {
  const kept = { HOME: '/home/user', PATH: '/usr/bin', TMPDIR: '/tmp/x', LANG: 'en_US.UTF-8', LC_CTYPE: 'UTF-8', XDG_RUNTIME_DIR: '/run/user/1', SDL_VIDEODRIVER: 'x11', MTL_HUD_ENABLED: '1' };
  const dropped = { GITHUB_PAT: 'x', OPENAI_KEY: 'x', DATABASE_URL: 'x', SENTRY_DSN: 'x', NODE_OPTIONS: 'x', ELECTRON_RUN_AS_NODE: '1', DYLD_INSERT_LIBRARIES: 'x', STEAM_API_KEY: 'x', LOADKIT_API_BASE: 'x' };
  expect(nativeEnvironment({ ...kept, ...dropped })).toEqual(kept);
});
it('launch appends transient args to the planned argv without changing job.launch', async () => {
  const f = await fixture();
  const { EventEmitter } = await import('node:events');
  const child = Object.assign(new EventEmitter(), { pid: 4242 });
  f.spawn.mockImplementation(() => { queueMicrotask(() => child.emit('spawn')); return child; });
  const before = JSON.stringify(f.job.launch);
  const { exited } = await f.service.launch(f.job, undefined, undefined, ['-AUTH_PASSWORD=X']);
  const argv = f.spawn.mock.calls[0]![1] as string[];
  expect(argv[argv.length - 1]).toBe('-AUTH_PASSWORD=X');
  expect(JSON.stringify(f.job.launch)).toBe(before);
  child.emit('exit', 0); await exited;
});

it('launch applies the profile, keeps required env, and puts only the hash in the spawn diagnostic', async () => {
  const f = await fixture();
  const { EventEmitter } = await import('node:events');
  const { profileHash } = await import('../launch-profile/profile-hash');
  const diagnostics: unknown[] = [];
  const service = createRunnerService({ root: f.runtimeRoot, host: { os: 'macos', arch: 'arm64' }, clientVersion: '0.1.43', env: { PATH: '/usr/bin' },
    spawn: f.spawn, fetch: f.fetch, processService: createProcessService({ spawn: f.spawn, diagnostic: e => diagnostics.push(e) }) });
  const child = Object.assign(new EventEmitter(), { pid: 4243 });
  f.spawn.mockImplementation(() => { queueMicrotask(() => child.emit('spawn')); return child; });
  const src = { kind: 'user' as const };
  const profile = { runner: null, env: { SECRET_MARKER_ENV: { value: 'secret-value', source: src } },
    addArgs: [{ value: '-secret-arg', source: src }], removeArgs: [], toggles: {}, ignored: [] };
  const { exited } = await service.launch(f.job, undefined, undefined, [], profile);
  const [, argv, options] = f.spawn.mock.calls[0] as [string, string[], { env: Record<string, string> }];
  expect(argv).toContain('-secret-arg');
  expect(options.env.SECRET_MARKER_ENV).toBe('secret-value');
  const spawned = diagnostics.find(e => (e as { event: string }).event === 'spawn');
  expect(spawned).toEqual({ event: 'spawn', code: 'started', profileHash: profileHash(profile) });
  expect(JSON.stringify(diagnostics)).not.toMatch(/secret/);
  child.emit('exit', 0); await exited;
});

it('forwards the diagnostic sink to the process service it creates', async () => {
  const f = await fixture();
  const { EventEmitter } = await import('node:events');
  const diagnostics: unknown[] = [];
  const service = createRunnerService({ root: f.runtimeRoot, host: { os: 'macos', arch: 'arm64' }, clientVersion: '0.1.43', env: { PATH: '/usr/bin' },
    spawn: f.spawn, fetch: f.fetch, diagnostic: e => diagnostics.push(e) });
  const child = Object.assign(new EventEmitter(), { pid: 4244 });
  f.spawn.mockImplementation(() => { queueMicrotask(() => child.emit('spawn')); return child; });
  const { exited } = await service.launch(f.job);
  child.emit('exit', 0); await exited;
  expect(diagnostics).toContainEqual({ event: 'spawn', code: 'started' });
  expect(diagnostics).toContainEqual({ event: 'exit', code: 'finished', exitCode: 0 });
});
