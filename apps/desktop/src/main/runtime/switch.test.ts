// @vitest-environment node
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { effectiveProfile, type EffectiveProfile } from '../../shared/launch-profile';
import { createRunnerService, RunnerDowngradeError } from './service';
import { manifestDigest, configurationDigest } from './manifest';
import { GE_PROTON_RUNNER_RELEASE } from './registry';
import { UMU_RUNNER_RELEASE, RunnerRegistry } from './registry';
import type { RunnerMetadata } from './runner-metadata';
import { openInstallJournal, type InstallJob } from '../game-install/journal';
import { rewriteMarkerForRunnerSwitch } from '../game-install/executor';
import { commitRunnerSwitch, reconcileInstallationRunner, reconcileRunnerSwitch, switchInstallationRunner } from '../game-install/runner-switch';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const PROTON: Record<string, Buffer> = { a: Buffer.from('proton-a'), b: Buffer.from('proton-b') };
async function fixture(options: { journal?: boolean; realIds?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-switch-'))); dirs.push(root);
  const installDir = join(root, 'Game'), runtimeRoot = join(root, 'runtime'); await mkdir(installDir);
  const launcher = Buffer.from('launcher'), header = Buffer.alloc(512);
  header.write('selected/run'); header.write(launcher.length.toString(8).padStart(11, '0') + '\0', 124); header[156] = 48;
  const launcherArchive = Buffer.concat([header, launcher, Buffer.alloc(512 - launcher.length), Buffer.alloc(1024)]);
  const archives: Record<string, Buffer> = { a: Buffer.from('archive-a'), b: Buffer.from('archive-b') };
  const make = (key: 'a' | 'b') => {
    const release = structuredClone(UMU_RUNNER_RELEASE); release.releaseId = options.realIds ? (key === 'a' ? UMU_RUNNER_RELEASE.releaseId : GE_PROTON_RUNNER_RELEASE.releaseId) : `test:${key}`;
    release.components[0] = { id: 'launcher', version: 'selected', download: { url: 'https://example.test/launcher', size: launcherArchive.length, sha256: sha(launcherArchive) }, archive: { format: 'tar', root: 'selected' }, entrypoint: { path: 'run', sha256: sha(launcher) } };
    release.components[1] = { id: 'proton', version: key, download: { url: `https://example.test/proton-${key}`, size: archives[key].length, sha256: sha(archives[key]) }, archive: { format: 'tar.gz', root: `Proton-${key}` }, entrypoint: { path: 'proton', sha256: sha(PROTON[key]) } };
    return release;
  };
  const a = make('a'), b = make('b');
  const metadata: RunnerMetadata[] = [
    { releaseId: a.releaseId, label: 'Build A', protonVersion: 'a', order: 100, capabilities: [] },
    { releaseId: b.releaseId, label: 'Build B', protonVersion: 'b', order: 200, capabilities: [] }];
  const registry = new RunnerRegistry([a, b], [], [{ profile: 'legacy-test', releaseId: a.releaseId, manifestDigest: manifestDigest(a), configurationDigest: configurationDigest(a) }]);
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
  const spawn = vi.fn((_c: string, _a: string[], o: { env?: NodeJS.ProcessEnv }) => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
    queueMicrotask(async () => { await mkdir(o.env!.WINEPREFIX!, { recursive: true }); await hooks.afterPrefix?.(); child.emit('exit', 0); });
    return child;
  });
  const d = { root: runtimeRoot, host: { os: 'linux' as const, arch: 'x64' as const }, clientVersion: '0.1.43', env: {}, registry, fetch, extractProton, spawn, ...(options.realIds ? {} : { metadata }), checkPrerequisites: async () => {} };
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
  await expect(f.service.switchRunner({ ...f.job, state: 'failed' } as InstallJob, f.b.releaseId, f.signal, ALLOW)).rejects.toThrow('not ready');
  expect(f.fetch.mock.calls.filter(c => String(c[0]).endsWith('-b'))).toHaveLength(0);
});
it('refuses a legacy installation with the exact fixed text', async () => {
  const f = await fixture(), mapping = f.d.registry.legacy('legacy-test')!;
  const legacy = { ...f.job, identity: { ...f.job.identity, runtimeProfile: 'legacy-test' }, selection: { ...f.job.selection!, layout: 'legacy' as const, configurationDigest: mapping.configurationDigest! } } as InstallJob;
  await expect(f.service.switchRunner(legacy, f.b.releaseId, f.signal, ALLOW)).rejects.toThrow(/^This installation predates runner choice; reinstall it to choose a Proton build\.$/);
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
it('a marker naming another job stops the commit before the journal; the commit leaves the prefix marker to the entry point', async () => {
  const f = await fixture({ journal: true });
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  const foreign = { id: randomUUID(), identity: f.job.identity };
  await writeFile(join(f.installDir, '.loadkit-install.json'), JSON.stringify(foreign));
  await expect(commitRunnerSwitch(f.job, result, { journal: f.journal })).rejects.toThrow('another installation');
  expect(await installMarker(f)).toEqual(foreign);
  expect(f.journal.list()[0]).toEqual(f.job);
  expect((await f.owner()).profile).toBe(f.b.releaseId);
});

/** The crash state from review: install marker B, prefix marker B, journal A. */
async function crashed() {
  const f = await fixture({ journal: true });
  const result = await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW);
  await rewriteMarkerForRunnerSwitch(f.job, { ...f.job.identity, runtimeProfile: f.b.releaseId } as never);
  return { f, result };
}
it('reconcile heals the crash state so the game launches on A again, and a fresh switch to B then succeeds', async () => {
  const { f } = await crashed();
  expect((await f.owner()).profile).toBe(f.b.releaseId);
  await expect(f.service.planLaunch(f.job)).rejects.toThrow();
  expect(await reconcileRunnerSwitch(f.job, { runner: f.service })).toBe(true);
  expect(await installMarker(f)).toEqual({ id: f.job.id, identity: f.job.identity });
  expect((await f.owner()).profile).toBe(f.a.releaseId);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
  expect(await reconcileRunnerSwitch(f.job, { runner: f.service })).toBe(false);
  const switched = await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.b.releaseId, options: ALLOW });
  expect(switched.job.selection).toMatchObject({ generation: 2, releaseId: f.b.releaseId });
  expect(switched.preparedOrder).toBe(200);
  await expect(f.service.planLaunch(switched.job)).resolves.toBeDefined();
});
it('the leased reconcile entry point heals the crash state with no switch wanted, and is a no-op when consistent', async () => {
  const { f } = await crashed();
  expect(await reconcileInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id })).toBe(true);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
  expect(await reconcileInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id })).toBe(false);
  expect(await reconcileInstallationRunner({ runner: f.service, journal: f.journal, jobId: randomUUID() })).toBe(false);
});
it('the entry point heals the crash state by itself', async () => {
  const { f } = await crashed();
  const switched = await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.b.releaseId, options: ALLOW });
  await expect(f.service.planLaunch(switched.job)).resolves.toBeDefined();
});
it('reconcile also repairs a prefix marker left ahead of the journal, and ignores foreign markers', async () => {
  const f = await fixture({ journal: true });
  await f.service.switchRunner(f.job, f.b.releaseId, f.signal, ALLOW); // prefix marker B, everything else A
  expect(await reconcileRunnerSwitch(f.job, { runner: f.service })).toBe(true);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
  const foreign = { id: f.job.id, identity: { ...f.job.identity, runtimeProfile: 'not-a-release' } };
  await writeFile(join(f.installDir, '.loadkit-install.json'), JSON.stringify(foreign));
  expect(await reconcileRunnerSwitch(f.job, { runner: f.service })).toBe(false);
  expect(await installMarker(f)).toEqual(foreign);
  const drifted = { id: f.job.id, identity: { ...f.job.identity, runtimeProfile: f.b.releaseId, buildId: 'other' } };
  await writeFile(join(f.installDir, '.loadkit-install.json'), JSON.stringify(drifted));
  expect(await reconcileRunnerSwitch(f.job, { runner: f.service })).toBe(false);
  expect(await installMarker(f)).toEqual(drifted);
});
it('a retried commit whose install marker already holds the target identity succeeds', async () => {
  const { f, result } = await crashed();
  const committed = await commitRunnerSwitch(f.job, result, { journal: f.journal });
  expect(committed.selection!.releaseId).toBe(f.b.releaseId);
  await expect(f.service.planLaunch(committed)).resolves.toBeDefined();
});
it('a stale pre-switch job can neither revert the prefix marker nor commit over a committed switch', async () => {
  const f = await fixture({ journal: true });
  const stale = f.job;
  const done = await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.b.releaseId, options: ALLOW });
  await expect(f.service.switchRunner(stale, f.b.releaseId, f.signal, { allowDowngrade: true })).rejects.toThrow();
  expect((await f.owner()).profile).toBe(f.b.releaseId);
  const restorePrefix = vi.fn(async () => {});
  // The journal already holds exactly this selection, so the stale commit is a harmless no-op; it must never roll anything back.
  await commitRunnerSwitch(stale, { selection: done.job.selection!, launch: done.job.launch!, preparedOrder: 200, restorePrefix }, { journal: f.journal });
  const other = { ...done.job.selection!, generation: 9 };
  await expect(commitRunnerSwitch(stale, { selection: other, launch: done.job.launch!, preparedOrder: 200, restorePrefix }, { journal: f.journal })).rejects.toThrow();
  expect(restorePrefix).not.toHaveBeenCalled();
  expect((await f.owner()).profile).toBe(f.b.releaseId);
  await expect(f.service.planLaunch(f.journal.list()[0])).resolves.toBeDefined();
});
it('switching A to B and back without a launch is still a downgrade; the message names the newer build', async () => {
  const f = await fixture({ journal: true });
  await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.b.releaseId, options: ALLOW });
  const error = await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.a.releaseId, options: ALLOW }).catch(e => e);
  expect(error).toBeInstanceOf(RunnerDowngradeError); expect(error.message).toContain('Build B'); expect(error.message).not.toContain('Build A');
  const high = await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.a.releaseId, options: { allowDowngrade: false, prefixTouchedOrder: 900 } }).catch(e => e);
  expect(high.message).toContain('newer Proton build');
  expect(f.journal.list()[0].selection!.releaseId).toBe(f.b.releaseId);
});
it('two concurrent switches never overlap: the second is refused as in use and a retry sees the committed state', async () => {
  const f = await fixture({ journal: true });
  const call = () => switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.b.releaseId, options: ALLOW });
  const [first, second] = await Promise.allSettled([call(), call()]);
  expect(first.status).toBe('fulfilled');
  expect(second).toMatchObject({ status: 'rejected', reason: { message: 'This installation is in use.' } });
  await expect(call()).rejects.toThrow('already selected');
  await expect(f.service.planLaunch(f.journal.list()[0])).resolves.toBeDefined();
});
it('a switch while the installation lease is held is refused and changes nothing', async () => {
  const f = await fixture({ journal: true }), before = JSON.stringify(f.journal.list());
  await f.service.processes.withMutation(f.job.id, async () => {
    await expect(switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: f.b.releaseId, options: ALLOW })).rejects.toThrow('in use');
  });
  expect(JSON.stringify(f.journal.list())).toBe(before); expect((await f.owner()).profile).toBe(f.a.releaseId);
  expect(f.fetch.mock.calls.filter(c => String(c[0]).endsWith('-b'))).toHaveLength(0);
});
it('the entry point maps filesystem and journal failures to one fixed message and heals', async () => {
  const f = await fixture({ journal: true });
  const failing = { list: () => f.journal.list(), finalizeSelection: f.journal.finalizeSelection, switchSelection: vi.fn(async () => { throw new Error('ENOSPC /secret/path'); }) };
  const error = await switchInstallationRunner({ runner: f.service, journal: failing, jobId: f.job.id, releaseId: f.b.releaseId, options: ALLOW }).then(() => new Error('did not reject'), (e: unknown) => e as Error);
  expect(error.message).toBe('The Proton build could not be switched.');
  expect(await installMarker(f)).toEqual({ id: f.job.id, identity: f.job.identity }); expect((await f.owner()).profile).toBe(f.a.releaseId);
  await expect(f.service.planLaunch(f.job)).resolves.toBeDefined();
});
it('switches the real UMU-Proton release to the real GE-Proton release with real metadata and route checks', async () => {
  const f = await fixture({ journal: true, realIds: true });
  expect(f.job.selection!.releaseId).toBe(UMU_RUNNER_RELEASE.releaseId);
  const done = await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: GE_PROTON_RUNNER_RELEASE.releaseId, options: ALLOW });
  expect(done.preparedOrder).toBe(1109); expect(done.job.selection).toMatchObject({ releaseId: GE_PROTON_RUNNER_RELEASE.releaseId, generation: 2 });
  const back = await switchInstallationRunner({ runner: f.service, journal: f.journal, jobId: f.job.id, releaseId: UMU_RUNNER_RELEASE.releaseId, options: ALLOW }).catch(e => e);
  expect(back).toBeInstanceOf(RunnerDowngradeError); expect(back.message).toContain('GE-Proton 11-9');
});

it.each([['gog', '123', 'gog'], ['epic', 'Catnip', 'egs']] as const)('launches a known %s game with its umu id, and with the generic one when unknown or turned off', async (store, gameId, umuStore) => {
  const f = await fixture();
  const job = { ...f.job, identity: { ...f.job.identity, store, gameId } } as InstallJob;
  await writeFile(join(f.installDir, '.loadkit-install.json'), JSON.stringify({ id: job.id, identity: job.identity }));
  await writeFile(f.markerPath, JSON.stringify({ ...await f.owner(), gameId }));
  const env = async (profile?: EffectiveProfile) => {
    f.spawn.mockClear();
    f.spawn.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), { pid: undefined, kill: vi.fn(() => true) });
      queueMicrotask(() => { child.emit('spawn'); setTimeout(() => child.emit('exit', 0), 5); });
      return child;
    });
    await (await f.service.launch(job, undefined, undefined, [], profile)).exited;
    return f.spawn.mock.calls[0]![2].env!;
  };
  // Preparing the prefix never runs a game's fix.
  expect(f.spawn.mock.calls[0]![2].env!.GAMEID).toBe('umu-default');
  expect(await env()).toMatchObject({ GAMEID: 'umu-default', STORE: umuStore });
  const fixes = join(f.service.paths(job).protonRoot, 'protonfixes');
  await mkdir(fixes); await writeFile(join(fixes, 'umu-database.csv'), `T,S,C,U\nGame,${umuStore},${gameId},umu-42,,,\n`);
  expect(await env()).toMatchObject({ GAMEID: 'umu-42', STORE: umuStore });
  expect(await f.service.communityFix(job)).toEqual({ umuId: 'umu-42', hasFix: false });
  const layer = (on: boolean) => effectiveProfile({ installationId: job.id, layers: [{ source: { kind: 'user' }, toggles: { 'community-fixes': on } }] }, () => []);
  expect(await env(layer(false))).toMatchObject({ GAMEID: 'umu-default' });
  expect(await env(layer(true))).toMatchObject({ GAMEID: 'umu-42' });
});
