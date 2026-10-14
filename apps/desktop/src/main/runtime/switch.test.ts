// @vitest-environment node
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createRunnerService, RunnerDowngradeError } from './service';
import { UMU_RUNNER_RELEASE, RunnerRegistry } from './registry';
import type { RunnerMetadata } from './runner-metadata';
import { openInstallJournal, type InstallJob } from '../game-install/journal';
import { commitRunnerSwitch } from '../game-install/runner-switch';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const PROTON: Record<string, Buffer> = { a: Buffer.from('proton-a'), b: Buffer.from('proton-b') };
async function fixture(options: { journal?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-switch-'))); dirs.push(root);
  const installDir = join(root, 'Game'), runtimeRoot = join(root, 'runtime'); await mkdir(installDir);
  const launcher = Buffer.from('launcher'), header = Buffer.alloc(512);
  header.write('selected/run'); header.write(launcher.length.toString(8).padStart(11, '0') + '\0', 124); header[156] = 48;
  const launcherArchive = Buffer.concat([header, launcher, Buffer.alloc(512 - launcher.length), Buffer.alloc(1024)]);
  const archives: Record<string, Buffer> = { a: Buffer.from('archive-a'), b: Buffer.from('archive-b') };
  const make = (key: 'a' | 'b') => {
    const release = structuredClone(UMU_RUNNER_RELEASE); release.releaseId = `test:${key}`;
    release.components[0] = { id: 'launcher', version: 'selected', download: { url: 'https://example.test/launcher', size: launcherArchive.length, sha256: sha(launcherArchive) }, archive: { format: 'tar', root: 'selected' }, entrypoint: { path: 'run', sha256: sha(launcher) } };
    release.components[1] = { id: 'proton', version: key, download: { url: `https://example.test/proton-${key}`, size: archives[key].length, sha256: sha(archives[key]) }, archive: { format: 'tar.gz', root: `Proton-${key}` }, entrypoint: { path: 'proton', sha256: sha(PROTON[key]) } };
    return release;
  };
  const a = make('a'), b = make('b');
  const metadata: RunnerMetadata[] = [
    { releaseId: a.releaseId, label: 'Build A', protonVersion: 'a', order: 100, capabilities: [] },
    { releaseId: b.releaseId, label: 'Build B', protonVersion: 'b', order: 200, capabilities: [] }];
  const registry = new RunnerRegistry([a, b], []);
  const failFetch = { on: false };
  const fetch = vi.fn(async (url: string) => {
    if (failFetch.on && url.includes('proton')) throw new Error('secret backend detail');
    const body = url.endsWith('launcher') ? launcherArchive : archives[url.endsWith('-b') ? 'b' : 'a'];
    return { ok: true, status: 200, contentLength: body.length, url, body: (async function* () { yield body; })() };
  });
  const extractProton = vi.fn(async (archive: string, destination: string) => {
    const key = (await readFile(archive, 'utf8')).endsWith('b') ? 'b' : 'a', path = join(destination, `Proton-${key}`);
    await mkdir(path); await writeFile(join(path, 'proton'), PROTON[key]); await chmod(join(path, 'proton'), 0o700);
    await writeFile(join(path, 'toolmanifest.vdf'), '"manifest" { "require_tool_appid" "1628350" }');
  });
  // Every prefix setup run "creates" the prefix and exits cleanly.
  const hooks: { afterPrefix?: () => Promise<void> } = {};
  const spawn = vi.fn((_c: string, _a: string[], o: { env: NodeJS.ProcessEnv }) => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
    queueMicrotask(async () => { await mkdir(o.env.WINEPREFIX!, { recursive: true }); await hooks.afterPrefix?.(); child.emit('exit', 0); });
    return child;
  });
  const d = { root: runtimeRoot, host: { os: 'linux' as const, arch: 'x64' as const }, clientVersion: '0.1.43', env: {}, registry, fetch, extractProton, spawn, metadata, checkPrerequisites: async () => {} };
  const service = createRunnerService(d), executable = join(installDir, 'Game.exe'), pe = Buffer.alloc(128);
  pe.write('MZ'); pe.writeUInt32LE(64, 60); pe.write('PE\0\0', 64); pe.writeUInt16LE(0x8664, 68); await writeFile(executable, pe);
  const identity = { loadkitUserId: 'owner', store: 'gog' as const, storeAccountId: '42', gameId: '123', name: 'Fixture', buildId: 'b', contentPlatform: 'windows' as const, language: 'en-US', installDir,
    storage: { path: root, anchor: root, device: (await stat(root)).dev }, backendRevision: 'r', runtimeProfile: a.releaseId };
  const journal = await openInstallJournal(join(root, 'jobs.json'));
  const launch0 = { kind: 'umu' as const, executable, args: ['-x'], workingDir: installDir, confidence: 'launched' as const };
  let job: InstallJob;
  if (options.journal) {
    job = await journal.create(identity, id => service.selectionFor(id, a));
    await writeFile(join(installDir, '.loadkit-install.json'), JSON.stringify({ id: job.id, identity: job.identity }));
    for (const state of ['preflight', 'downloading', 'verifying', 'configuring'] as const) job = await journal.transition(job.id, job.attempt, state);
    job = await journal.complete(job.id, job.attempt, await service.prepareInstallation(job, launch0, new AbortController().signal));
  } else {
    job = { id: randomUUID(), state: 'verifying', attempt: 1, updatedAt: new Date().toISOString(), identity, launch: launch0 } as unknown as InstallJob;
    job.selection = service.selectionFor(job.id, a);
    await writeFile(join(installDir, '.loadkit-install.json'), JSON.stringify({ id: job.id, identity: job.identity }));
    job.launch = await service.prepareInstallation(job, job.launch!, new AbortController().signal); job.state = 'ready';
  }
  const markerPath = `${service.paths(job).prefixPath}.loadkit-owner.json`;
  return { root, installDir, service, d, a, b, job, fetch, spawn, markerPath, failFetch, hooks, journal, signal: new AbortController().signal,
    owner: async () => JSON.parse(await readFile(markerPath, 'utf8')) };
}
const ALLOW = { allowDowngrade: false };
it('prepares another build in the next generation slot, moves the prefix marker and returns a route that plans', async () => {
  const f = await fixture();
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  expect(result.selection).toMatchObject({ generation: 2, releaseId: f.b.releaseId, prefixId: f.job.id, installationId: f.job.id, layout: 'managed' });
  const oldPaths = f.service.paths(f.job);
  expect(result.launch).toMatchObject({ kind: 'umu', executable: f.job.launch!.executable, args: ['-x'], confidence: 'launched' });
  expect(result.launch).toMatchObject({ dataRoot: join(f.root, 'runtime', 'installations', f.job.id, '2', 'data') });
  expect(result.launch.kind === 'umu' && result.launch.dataRoot).not.toBe(oldPaths.dataRoot);
  expect((await f.owner()).profile).toBe(f.b.releaseId);
  const switched = { ...f.job, selection: result.selection, launch: result.launch, identity: { ...f.job.identity, runtimeProfile: f.b.releaseId } } as InstallJob;
  await writeFile(join(f.installDir, '.loadkit-install.json'), JSON.stringify({ id: f.job.id, identity: switched.identity }));
  await expect(f.service.planLaunch(switched)).resolves.toMatchObject({ command: f.service.paths(switched).componentPaths.launcher });
  // The previous route is untouched on disk but no longer matches the marker: it fails closed instead of half-launching.
  await expect(f.service.planLaunch(f.job)).rejects.toThrow();
});
it('does not write the journal-owned install marker', async () => {
  const f = await fixture(), before = await readFile(join(f.installDir, '.loadkit-install.json'), 'utf8');
  await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  expect(await readFile(join(f.installDir, '.loadkit-install.json'), 'utf8')).toBe(before);
});
it('keeps the previous selection when preparation fails, with a fixed message and the prefix marker unchanged', async () => {
  const f = await fixture(); f.failFetch.on = true;
  const error = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW).catch(e => e as Error);
  expect(error).toBeInstanceOf(Error); expect((error as Error).message).not.toContain('secret');
  expect((await f.owner()).profile).toBe(f.a.releaseId);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
});
it('puts the prefix marker back when a failure comes after the marker moved', async () => {
  const f = await fixture();
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  expect((await f.owner()).profile).toBe(f.b.releaseId);
  await result.restorePrefix();
  expect((await f.owner()).profile).toBe(f.a.releaseId);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
});
it('restores the prefix marker when a step after the marker move fails', async () => {
  const f = await fixture(), receipt = join(f.root, 'runtime', 'installations', f.job.id, '2', 'instance.json');
  // The receipt is written last; a directory in its place makes that write fail once the prefix marker has moved.
  f.hooks.afterPrefix = async () => { await rm(receipt, { force: true }); await mkdir(join(receipt, 'x'), { recursive: true }); };
  await expect(f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW)).rejects.toThrow('could not be switched');
  expect(f.spawn).toHaveBeenCalledTimes(2);
  expect((await f.owner()).profile).toBe(f.a.releaseId);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
});
it('refuses a downgrade unless allowed, naming the newer build', async () => {
  const f = await fixture();
  const onB = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  const jobB = { ...f.job, selection: onB.selection, launch: onB.launch, identity: { ...f.job.identity, runtimeProfile: f.b.releaseId } } as InstallJob;
  await writeFile(join(f.installDir, '.loadkit-install.json'), JSON.stringify({ id: f.job.id, identity: jobB.identity }));
  const error = await f.service.switchRunner(jobB, f.a.releaseId, f.signal, ALLOW).catch(e => e);
  expect(error).toBeInstanceOf(RunnerDowngradeError); expect(error.message).toContain('Build B');
  expect((await f.owner()).profile).toBe(f.b.releaseId);
  const back = await f.service.switchRunner(jobB, f.a.releaseId, f.signal, { allowDowngrade: true });
  expect(back.selection).toMatchObject({ generation: 3, releaseId: f.a.releaseId });
  expect((await f.owner()).profile).toBe(f.a.releaseId);
});
it('compares against the newest build that already ran the game, not just the current one', async () => {
  const f = await fixture();
  const error = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, { allowDowngrade: false, lastRunOrder: 300 }).catch(e => e);
  expect(error).toBeInstanceOf(RunnerDowngradeError);
  await expect(f.service.switchRunner(f.job, f.b.releaseId, f.signal, { allowDowngrade: true, lastRunOrder: 300 })).resolves.toBeDefined();
});
it('refuses unknown, unlisted, same and legacy selections with fixed wording', async () => {
  const f = await fixture();
  await expect(f.service.switchRunner(f.job, 'test:nope', f.signal, ALLOW)).rejects.toThrow('not available');
  await expect(f.service.switchRunner(f.job, f.a.releaseId, f.signal, ALLOW)).rejects.toThrow('already selected');
  const legacy = { ...f.job, selection: { ...f.job.selection!, layout: 'legacy' as const } } as InstallJob;
  await expect(f.service.switchRunner(legacy, f.b.releaseId, f.signal, ALLOW)).rejects.toThrow();
  await expect(f.service.switchRunner({ ...f.job, state: 'failed' } as InstallJob, f.b.releaseId, f.signal, ALLOW)).rejects.toThrow('not ready');
  expect(f.fetch.mock.calls.filter(c => String(c[0]).endsWith('-b'))).toHaveLength(0);
});
it('refuses a different route (native) as a target', async () => {
  const f = await fixture();
  await expect(f.service.switchRunner(f.job, 'loadkit:native-macos-arm64-v1', f.signal, ALLOW)).rejects.toThrow('not available');
});
it('still refuses a prefix marker naming another job, game or folder, and an unexpected profile', async () => {
  for (const patch of [{ jobId: randomUUID() }, { gameId: '999' }, { installDir: '/elsewhere' }, { profile: 'something-else' }]) {
    const f = await fixture(), saved = await f.owner();
    await writeFile(f.markerPath, JSON.stringify({ ...saved, ...patch }));
    await expect(f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW)).rejects.toThrow();
    expect(JSON.parse(await readFile(f.markerPath, 'utf8'))).toEqual({ ...saved, ...patch });
  }
});
it('leaves no marker temp files behind', async () => {
  const f = await fixture(); await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  expect((await readdir(f.root)).filter(name => name.endsWith('.tmp'))).toEqual([]);
});

const installMarker = async (f: Awaited<ReturnType<typeof fixture>>) => JSON.parse(await readFile(join(f.installDir, '.loadkit-install.json'), 'utf8'));
it('commit moves the install marker, journal and identity together, and the committed job plans and launches', async () => {
  const f = await fixture({ journal: true });
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  const committed = await commitRunnerSwitch(f.job, result, { journal: f.journal });
  expect(committed).toMatchObject({ state: 'ready', selection: { generation: 2, releaseId: f.b.releaseId }, identity: { runtimeProfile: f.b.releaseId } });
  expect(JSON.stringify((await installMarker(f))).includes(f.b.releaseId)).toBe(true);
  expect(JSON.stringify(await installMarker(f))).toBe(JSON.stringify({ id: committed.id, identity: committed.identity }));
  expect(f.journal.list()[0]).toEqual(committed);
  await expect(f.service.planLaunch(committed)).resolves.toMatchObject({ command: f.service.paths(committed).componentPaths.launcher });
  await expect(f.service.planLaunch(f.job)).rejects.toThrow();
  expect((await f.owner()).profile).toBe(f.b.releaseId);
});
it('a journal failure restores the install marker and prefix marker, and the old job still plans', async () => {
  const f = await fixture({ journal: true });
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  const failing = { list: () => f.journal.list(), switchSelection: vi.fn(async () => { throw new Error('disk full'); }) };
  await expect(commitRunnerSwitch(f.job, result, { journal: failing })).rejects.toThrow('disk full');
  expect(await installMarker(f)).toEqual({ id: f.job.id, identity: f.job.identity });
  expect(JSON.stringify(await installMarker(f))).toBe(JSON.stringify({ id: f.job.id, identity: f.job.identity }));
  expect((await f.owner()).profile).toBe(f.a.releaseId);
  expect(f.journal.list()[0]).toEqual(f.job);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
});
it('a journal that published before reporting failure is treated as committed, not rolled back', async () => {
  const f = await fixture({ journal: true });
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  const flaky = { list: () => f.journal.list(), switchSelection: vi.fn(async (...args: Parameters<typeof f.journal.switchSelection>) => { await f.journal.switchSelection(...args); throw new Error('fsync failed'); }) };
  const committed = await commitRunnerSwitch(f.job, result, { journal: flaky });
  expect(committed.selection!.releaseId).toBe(f.b.releaseId);
  await expect(f.service.planLaunch(committed)).resolves.toBeDefined();
});
it('a marker naming another job stops the commit before the journal or prefix change', async () => {
  const f = await fixture({ journal: true });
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  const foreign = { id: randomUUID(), identity: f.job.identity };
  await writeFile(join(f.installDir, '.loadkit-install.json'), JSON.stringify(foreign));
  await expect(commitRunnerSwitch(f.job, result, { journal: f.journal })).rejects.toThrow('another installation');
  expect(await installMarker(f)).toEqual(foreign);
  expect(f.journal.list()[0]).toEqual(f.job);
  expect((await f.owner()).profile).toBe(f.a.releaseId);
});
