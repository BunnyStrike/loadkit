import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { openInstallJournal, type InstallIdentity, type InstallJob } from '../game-install/journal';
import { migrateLegacyInstallJobs } from './migration';
import { builtInRunnerRegistry, NATIVE_RUNNER_RELEASE, RunnerRegistry, UMU_RUNNER_RELEASE } from './registry';
import { manifestDigest } from './manifest';
import { UMU_CONFIGURATION_HASH, UMU_LAUNCHER, UMU_PROTON, UMU_RUNTIME_PROFILE } from './umu';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const identity: InstallIdentity = {
  loadkitUserId: 'fixture-user', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture', buildId: 'build-a',
  contentPlatform: 'osx', language: 'en-US', installDir: '/fixture/Game', storage: { path: '/fixture', anchor: '/fixture', device: 1 },
  backendRevision: 'pinned', runtimeProfile: 'native-arm64',
};
function job(proton = false, state: InstallJob['state'] = 'ready'): InstallJob {
  const base: InstallJob = { id: randomUUID(), identity: proton ? { ...identity, contentPlatform: 'windows', runtimeProfile: UMU_RUNTIME_PROFILE } : identity,
    state, attempt: 3, updatedAt: '2026-09-20T00:00:00.000Z' };
  if (state === 'ready') base.launch = proton ? {
    kind: 'umu', executable: '/fixture/Game/game.exe', args: [], workingDir: '/fixture/Game', confidence: 'not-launched',
    runnerPath: '/fixture/umu/umu-run', runnerSha256: UMU_LAUNCHER.executableSha256,
    protonPath: '/fixture/proton/proton', protonSha256: UMU_PROTON.executableSha256,
    prefixPath: '/fixture/prefix', dataRoot: '/fixture/data', cacheRoot: '/fixture/cache', configurationHash: UMU_CONFIGURATION_HASH,
  } : { kind: 'native', executable: '/fixture/Game/game', args: [], workingDir: '/fixture/Game', confidence: 'not-launched' };
  return base;
}
async function fixture(jobs: InstallJob[]) {
  const dir = await mkdtemp(join(tmpdir(), 'loadkit-migration-')); dirs.push(dir);
  const file = join(dir, 'jobs.json'), bytes = JSON.stringify({ version: 1, jobs }, null, 2);
  await writeFile(file, bytes);
  return { file, bytes, journal: await openInstallJournal(file) };
}
it.each([false, true])('adopts verified native/proton legacy installs preserving owner identity and attempt (proton=%s)', async proton => {
  const original = job(proton), { file, bytes, journal } = await fixture([original]);
  await migrateLegacyInstallJobs(journal, { verifyReady: async (candidate, release) => {
    expect(candidate.identity).toEqual(original.identity);
    expect(release.adapterId).toBe(proton ? 'umu' : 'native');
    return { status: 'verified', dependencyObservations: proton ? [{ id: 'steam-runtime', status: 'known', metadata: { build: 'fixture-build' } }] : [] };
  } });
  const migrated = journal.list()[0];
  expect(migrated).toMatchObject({ id: original.id, identity: original.identity, attempt: 3, state: 'ready', launch: original.launch,
    selection: { installationId: original.id, layout: 'legacy', generation: 1, releaseId: proton ? UMU_RUNNER_RELEASE.releaseId : NATIVE_RUNNER_RELEASE.releaseId }, selectionFinalized: true });
  expect(JSON.stringify(migrated.identity)).toBe(JSON.stringify(original.identity));
  if (proton) expect(migrated.selection?.configurationDigest).toBe(UMU_CONFIGURATION_HASH);
  else expect(migrated.identity).not.toHaveProperty('configurationHash');
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe(bytes);
});
it('requires main-process verification for ready rows and rejects failed verification without altering launch evidence', async () => {
  const original = job(), { journal } = await fixture([original]);
  await migrateLegacyInstallJobs(journal);
  expect(journal.list()[0]).toMatchObject({ recovery: { code: 'legacy-verification-required' } });
  expect(journal.list()[0].selection).toBeUndefined();
  await migrateLegacyInstallJobs(journal, { verifyReady: async () => ({ status: 'recovery', message: 'Restore the missing executable before trying again.' }) });
  expect(journal.list()[0]).toMatchObject({ launch: original.launch, recovery: { code: 'legacy-verification-failed' } });
  expect(journal.list()[0].selection).toBeUndefined();
});
it('pins interrupted and canceled legacy jobs without verification, execution or defaults', async () => {
  for (const state of ['interrupted', 'canceled'] as const) {
    const original = job(true, state), { journal, file } = await fixture([original]);
    await migrateLegacyInstallJobs(journal, { verifyReady: async () => { throw new Error('Non-ready jobs must never execute verification'); } });
    const pin = journal.list()[0].selection;
    expect(pin).toMatchObject({ releaseId: UMU_RUNNER_RELEASE.releaseId, prefixId: original.id, layout: 'legacy' });
    expect(journal.list()[0].selectionFinalized).toBe(false);
    await journal.transition(original.id, 3, 'preflight');
    expect((await openInstallJournal(file)).list()[0]).toMatchObject({ identity: original.identity, selection: pin, attempt: 4, state: 'interrupted' });
  }
});
it('preserves provisional identity when verified Steam Runtime metadata is unknown', async () => {
  const { journal, file } = await fixture([job(true)]);
  await migrateLegacyInstallJobs(journal, { verifyReady: async () => ({ status: 'verified', dependencyObservations: [{ id: 'steam-runtime', status: 'unknown' }] }) });
  const adopted = journal.list()[0];
  expect(adopted).toMatchObject({ state: 'ready', selectionFinalized: false, selection: { layout: 'legacy' } });
  expect(adopted.recovery).toBeUndefined();
  const reopened = await openInstallJournal(file);
  await migrateLegacyInstallJobs(reopened, { verifyReady: async () => { throw new Error('Already adopted rows are never reselected'); } });
  expect(reopened.list()[0].selection).toEqual(adopted.selection);
});
it('never replaces unknown legacy profiles with an available default', async () => {
  const original = job(false, 'canceled'); original.identity = { ...identity, runtimeProfile: 'unknown-old-runtime' };
  const { journal } = await fixture([original]);
  await migrateLegacyInstallJobs(journal);
  expect(journal.list()[0]).toMatchObject({ identity: original.identity, recovery: { code: 'unknown-legacy-profile' } });
  expect(journal.list()[0].selection).toBeUndefined();
  await expect(journal.transition(original.id, 3, 'preflight')).rejects.toThrow('recovery');
});
it('changing registry defaults cannot change an adopted release or finalized observation', async () => {
  const { journal } = await fixture([job()]);
  await migrateLegacyInstallJobs(journal, { verifyReady: async () => ({ status: 'verified', dependencyObservations: [] }) });
  const before = journal.list()[0];
  expect(before.selectionFinalized).toBe(true);
  const different = { ...NATIVE_RUNNER_RELEASE, releaseId: 'fixture:other-native' };
  const registry = new RunnerRegistry([NATIVE_RUNNER_RELEASE, different], [{ host: different.host, content: different.content, releaseId: different.releaseId, manifestDigest: manifestDigest(different) }], []);
  await migrateLegacyInstallJobs(journal, { registry });
  expect(journal.list()[0]).toEqual(before);
});
it('does not adopt a legacy profile attached to incompatible content', async () => {
  const original = job(false, 'canceled'); original.identity = { ...identity, contentPlatform: 'windows' };
  const { journal } = await fixture([original]);
  await migrateLegacyInstallJobs(journal, { registry: builtInRunnerRegistry });
  expect(journal.list()[0]).toMatchObject({ recovery: { code: 'legacy-verification-failed' } });
  expect(journal.list()[0].selection).toBeUndefined();
});

it('refuses to relabel a legacy ready runtime with a different configuration or adapter', async () => {
  for (const mismatch of ['configuration', 'adapter'] as const) {
    const original = job(true);
    if (original.launch?.kind !== 'umu') throw new Error('Expected umu fixture');
    if (mismatch === 'configuration') original.launch.configurationHash = 'd'.repeat(64);
    else original.launch = { kind: 'native', executable: '/fixture/Game/game', args: [], workingDir: '/fixture/Game', confidence: 'not-launched' };
    const { journal } = await fixture([original]);
    await migrateLegacyInstallJobs(journal, { verifyReady: async () => ({ status: 'verified', dependencyObservations: [] }) });
    expect(journal.list()[0]).toMatchObject({ recovery: { code: 'legacy-verification-failed' } });
    expect(journal.list()[0].selection).toBeUndefined();
  }
});
