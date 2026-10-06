// @vitest-environment node
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createRunnerService } from './service';
import { UMU_RUNNER_RELEASE, RunnerRegistry } from './registry';
import { manifestDigest, configurationDigest } from './manifest';
import type { InstallJob } from '../game-install/journal';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-provision-'))); dirs.push(root);
  const installDir = join(root, 'Game'), runtimeRoot = join(root, 'runtime'); await mkdir(installDir);
  const launcher = Buffer.from('launcher'), proton = Buffer.from('proton'), header = Buffer.alloc(512);
  header.write('selected/run'); header.write(launcher.length.toString(8).padStart(11, '0') + '\0', 124); header[156] = 48;
  const launcherArchive = Buffer.concat([header, launcher, Buffer.alloc(512 - launcher.length), Buffer.alloc(1024)]), protonArchive = Buffer.from('proton-archive');
  const release = structuredClone(UMU_RUNNER_RELEASE); release.releaseId = 'test:selected';
  release.components[0] = { id: 'launcher', version: 'selected', download: { url: 'https://example.test/launcher', size: launcherArchive.length, sha256: sha(launcherArchive) }, archive: { format: 'tar', root: 'selected' }, entrypoint: { path: 'run', sha256: sha(launcher) } };
  release.components[1] = { id: 'proton', version: 'selected', download: { url: 'https://example.test/proton', size: protonArchive.length, sha256: sha(protonArchive) }, archive: { format: 'tar.gz', root: 'Selected-Proton' }, entrypoint: { path: 'proton', sha256: sha(proton) } };
  const registry = new RunnerRegistry([release], [], [{ profile: 'legacy-test', releaseId: release.releaseId, manifestDigest: manifestDigest(release), configurationDigest: configurationDigest(release) }]);
  const fetch = vi.fn(async (url: string) => { const body = url.endsWith('launcher') ? launcherArchive : protonArchive;
    return { ok: true, status: 200, contentLength: body.length, url, body: (async function* () { yield body; })() }; });
  const extractProton = vi.fn(async (_archive: string, destination: string, _signal: AbortSignal) => {
    _signal.throwIfAborted();
    const path = join(destination, 'Selected-Proton'); await mkdir(path); await writeFile(join(path, 'proton'), proton); await chmod(join(path, 'proton'), 0o700);
    await writeFile(join(path, 'toolmanifest.vdf'), '"manifest" { "require_tool_appid" "1628350" }');
  });
  const children: Array<EventEmitter & { kill: ReturnType<typeof vi.fn> }> = [];
  const spawn = vi.fn(() => { const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) }); children.push(child); return child; });
  const d = { root: runtimeRoot, host: { os: 'linux' as const, arch: 'x64' as const }, clientVersion: '0.1.43', env: {}, registry, fetch, extractProton, spawn, checkPrerequisites: async () => {} };
  const service = createRunnerService(d), executable = join(installDir, 'Game.exe'), pe = Buffer.alloc(128);
  pe.write('MZ'); pe.writeUInt32LE(64, 60); pe.write('PE\0\0', 64); pe.writeUInt16LE(0x8664, 68); await writeFile(executable, pe);
  const job = { id: randomUUID(), state: 'verifying', attempt: 1, updatedAt: new Date().toISOString(),
    identity: { loadkitUserId: 'owner', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture', buildId: 'b', contentPlatform: 'windows', language: 'en-US', installDir,
      storage: { path: root, anchor: root, device: (await stat(root)).dev }, backendRevision: 'r', runtimeProfile: release.releaseId },
    launch: { kind: 'umu', executable, args: [], workingDir: installDir, confidence: 'not-launched' } } as unknown as InstallJob;
  job.selection = service.selectionFor(job.id, release);
  await writeFile(join(installDir, '.loadkit-install.json'), JSON.stringify({ id: job.id, identity: job.identity }));
  return { root, service, d, release, job, children, fetch, extractProton, spawn };
}
it('serializes selected provisioning, uses manifest members, and preserves published trees on damage', async () => {
  const f = await fixture(), signal = new AbortController().signal;
  await Promise.all([f.service.ensureInstance(f.job, signal), f.service.ensureInstance(f.job, signal)]);
  expect(f.extractProton).toHaveBeenCalledTimes(1); expect(f.fetch).toHaveBeenCalledTimes(2);
  const p = f.service.paths(f.job); expect(await readFile(p.componentPaths.launcher, 'utf8')).toBe('launcher');
  await writeFile(p.componentPaths.proton, 'corrupt');
  await expect(f.service.ensureInstance(f.job, signal)).rejects.toThrow('damaged');
  expect(await readFile(p.componentPaths.proton, 'utf8')).toBe('corrupt'); expect(f.extractProton).toHaveBeenCalledTimes(1);
});
it('waits for prefix worker exit on cancellation and persists no false success', async () => {
  const f = await fixture(), stop = new AbortController();
  const pending = f.service.prepareInstallation(f.job, f.job.launch!, stop.signal), rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(f.children).toHaveLength(1));
  let completed = false; void pending.then(() => { completed = true; }, () => { completed = true; });
  stop.abort(); expect(f.children[0].kill).toHaveBeenCalled(); await Promise.resolve(); expect(completed).toBe(false);
  f.children[0].emit('exit', 0); await rejected;
});
it('rejects forged local hashes and tracks observation drift without preventing intact unresolved launch plans', async () => {
  const f = await fixture(), pending = f.service.prepareInstallation(f.job, f.job.launch!, new AbortController().signal);
  await vi.waitFor(() => expect(f.children).toHaveLength(1));
  const p = f.service.paths(f.job); await mkdir(p.prefixPath);
  const delegated = join(p.dataRoot, 'umu', 'steamrt3'); await mkdir(join(delegated, 'sniper_platform_0.1'), { recursive: true });
  await writeFile(join(delegated, 'VERSIONS.txt'), 'sniper\t0.1\tbuild-a\n'); f.children[0].emit('exit', 0);
  f.job.launch = await pending; f.job.state = 'ready';
  const facts = await f.service.inspectInstallation(f.job); expect(facts.dependencyStatus).toBe('resolved');
  f.job.selection!.instanceId = facts.instanceId!; f.job.selectionFinalized = true;
  await writeFile(join(delegated, 'VERSIONS.txt'), 'sniper\t0.1\tbuild-b\n');
  expect(await f.service.inspectInstallation(f.job)).toMatchObject({ integrity: 'intact', dependencyStatus: 'drifted', runnerVersion: undefined });
  await rm(join(delegated, 'VERSIONS.txt'));
  expect(await f.service.inspectInstallation(f.job)).toMatchObject({ integrity: 'intact', dependencyStatus: 'unresolved' });
  await expect(f.service.planLaunch(f.job)).resolves.toMatchObject({ command: p.componentPaths.launcher });
  const forged = { ...f.job, launch: { ...f.job.launch, runnerSha256: sha(Buffer.from('evil')) } } as unknown as InstallJob;
  await writeFile(p.componentPaths.launcher, 'evil');
  await expect(f.service.planLaunch(forged)).rejects.toThrow(); expect(f.spawn).toHaveBeenCalledTimes(1);
});
it('does not clean staging until a canceled extraction actually finishes', async () => {
  const f = await fixture(), stop = new AbortController(); let stage = '', end!: () => void;
  f.extractProton.mockImplementation(async (_archive, destination) => { stage = destination; await new Promise<void>(resolve => { end = resolve; }); throw new Error('canceled'); });
  const pending = f.service.ensureInstance(f.job, stop.signal), rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(stage).not.toBe('')); stop.abort();
  expect((await stat(stage)).isDirectory()).toBe(true); end(); await rejected;
  await expect(stat(stage)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('shares component bytes but returns separate installation data roots under concurrent setup', async () => {
  const f = await fixture(), other = structuredClone(f.job); other.id = randomUUID(); other.selection = f.service.selectionFor(other.id, f.release);
  const [a, b] = await Promise.all([f.service.ensureInstance(f.job, new AbortController().signal), f.service.ensureInstance(other, new AbortController().signal)]);
  expect(a!.launcherPath).toBe(b!.launcherPath); expect(a!.dataRoot).not.toBe(b!.dataRoot); expect(a!.cacheRoot).not.toBe(b!.cacheRoot);
  expect(f.extractProton).toHaveBeenCalledTimes(1);
  expect(JSON.parse(await readFile(f.service.paths(f.job).receipt, 'utf8')).dataRoot).toBe(a!.dataRoot);
  expect(JSON.parse(await readFile(f.service.paths(other).receipt, 'utf8')).dataRoot).toBe(b!.dataRoot);
});
it('refuses a different selected release on an existing owned identity', async () => {
  const f = await fixture(); f.job.identity.runtimeProfile = 'different-release';
  await expect(f.service.ensureInstance(f.job, new AbortController().signal)).rejects.toThrow();
  expect(f.fetch).not.toHaveBeenCalled();
});
it('adopts a complete archived layout read-only and provisions only unfinished exact legacy jobs', async () => {
  const f = await fixture();
  f.job.identity.runtimeProfile = 'legacy-test'; f.job.selection!.layout = 'legacy';
  await writeFile(join(f.job.identity.installDir, '.loadkit-install.json'), JSON.stringify({ id: f.job.id, identity: f.job.identity }));
  const mapping = f.d.registry.legacy('legacy-test')!;
  expect((await f.service.verifyLegacy({ ...f.job, state: 'ready', selection: undefined }, f.release, mapping)).status).toBe('recovery');
  expect(f.fetch).not.toHaveBeenCalled();
  const pending = f.service.prepareInstallation(f.job, f.job.launch!, new AbortController().signal);
  await vi.waitFor(() => expect(f.children).toHaveLength(1)); await mkdir(f.service.paths(f.job).prefixPath); f.children[0].emit('exit', 0);
  f.job.launch = await pending; f.job.state = 'ready';
  const fetches = f.fetch.mock.calls.length, spawns = f.spawn.mock.calls.length;
  expect((await f.service.verifyLegacy({ ...f.job, selection: undefined }, f.release, mapping)).status).toBe('verified');
  expect(f.fetch).toHaveBeenCalledTimes(fetches); expect(f.spawn).toHaveBeenCalledTimes(spawns);
});
