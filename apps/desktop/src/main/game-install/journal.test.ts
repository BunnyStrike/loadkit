import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
const publicationFault = vi.hoisted(() => ({ rename: false, link: false }));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  const overridden = { ...fs,
    rename: async (...args: Parameters<typeof fs.rename>) => {
      if (publicationFault.rename) { publicationFault.rename = false; throw new Error('Injected journal publication failure'); }
      return fs.rename(...args);
    },
    link: async (...args: Parameters<typeof fs.link>) => {
      if (publicationFault.link) { publicationFault.link = false; throw new Error('Injected backup publication failure'); }
      return fs.link(...args);
    },
  };
  return { ...overridden, default: overridden };
});
import { openInstallJournal, type InstallIdentity } from './journal';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'loadkit-job-test-')); dirs.push(dir);
  const file = join(dir, 'jobs.json');
  return { file, journal: await openInstallJournal(file) };
}
const identity: InstallIdentity = {
  loadkitUserId: 'fixture-user', store: 'gog', storeAccountId: '42', gameId: '123', name: 'Fixture Game', buildId: 'build-a',
  contentPlatform: 'osx', language: 'en-US', installDir: '/games/Test',
  storage: { path: '/games', anchor: '/games', device: 1 }, backendRevision: 'pinned', runtimeProfile: 'native-arm64',
};
it('recovers an active download as interrupted with its exact identity and explicit new attempt', async () => {
  const { file, journal } = await fixture();
  let job = await journal.create(identity);
  job = await journal.transition(job.id, job.attempt, 'preflight');
  await journal.transition(job.id, job.attempt, 'downloading');
  const recovered = await openInstallJournal(file);
  expect(recovered.list()[0]).toMatchObject({ state: 'interrupted', identity, attempt: 1 });
  const resumed = await recovered.transition(job.id, 1, 'preflight');
  expect(resumed.attempt).toBe(2);
  await expect(recovered.transition(job.id, 1, 'failed')).rejects.toThrow('changed');
  expect(recovered.list()[0].state).toBe('preflight');
});
it('serializes competing starts so only one downloader can run', async () => {
  const { journal } = await fixture();
  const a = await journal.create(identity);
  const b = await journal.create({ ...identity, installDir: '/games/Other', gameId: '456' });
  const results = await Promise.allSettled([journal.transition(a.id, 0, 'preflight'), journal.transition(b.id, 0, 'preflight')]);
  expect(results.map(value => value.status)).toEqual(['fulfilled', 'rejected']);
});
it('does not mark download exit as ready and cancellation preserves folder ownership', async () => {
  const { file, journal } = await fixture();
  const job = await journal.create(identity);
  await journal.transition(job.id, 0, 'preflight');
  await journal.transition(job.id, 1, 'downloading');
  await expect(journal.transition(job.id, 1, 'ready')).rejects.toThrow('changed');
  await journal.transition(job.id, 1, 'canceled');
  await expect(journal.create({ ...identity, storeAccountId: '99' })).rejects.toThrow('already belongs');
  const reopened = await openInstallJournal(file);
  expect(reopened.list()[0].state).toBe('canceled');
});
it('records the verified launch route in the same write that marks an install ready', async () => {
  const { journal } = await fixture();
  let job = await journal.create(identity);
  job = await journal.transition(job.id, 0, 'preflight');
  job = await journal.transition(job.id, 1, 'downloading');
  job = await journal.transition(job.id, 1, 'verifying');
  job = await journal.transition(job.id, 1, 'configuring');
  await expect(journal.transition(job.id, 1, 'ready')).rejects.toThrow('changed');
  const ready = await journal.complete(job.id, 1, {
    kind: 'native', executable: '/games/Test/Contents/MacOS/game', args: [], workingDir: '/games/Test', confidence: 'not-launched',
  });
  expect(ready).toMatchObject({ state: 'ready', launch: { executable: '/games/Test/Contents/MacOS/game' } });
});
it('fails closed on corrupt history without overwriting it', async () => {
  const { file } = await fixture();
  await writeFile(file, '{broken');
  await expect(openInstallJournal(file)).rejects.toThrow('Could not read');
  expect(await readFile(file, 'utf8')).toBe('{broken');
});
it('upgrades an existing native launch record that predates the route kind', async () => {
  const { file } = await fixture();
  await writeFile(file, JSON.stringify({ version: 1, jobs: [{ id: crypto.randomUUID(), identity, state: 'ready', attempt: 1,
    updatedAt: new Date().toISOString(), launch: { executable: '/games/Test/Contents/MacOS/game', args: [],
      workingDir: '/games/Test', confidence: 'not-launched' } }] }));
  const journal = await openInstallJournal(file);
  expect(journal.list()[0].launch?.kind).toBe('native');
});
it('rejects credential fields and returns detached snapshots', async () => {
  const { journal } = await fixture();
  await expect(journal.create({ ...identity, token: 'fixture-secret' } as InstallIdentity)).rejects.toThrow();
  const job = await journal.create(identity);
  job.identity.buildId = 'modified';
  journal.list()[0].identity.buildId = 'modified-again';
  expect(journal.list()[0].identity.buildId).toBe('build-a');
});

const selection = (id: string) => ({
  schemaVersion: 1 as const, installationId: id, generation: 1,
  releaseId: 'loadkit:native-macos-arm64-v1', manifestDigest: 'a'.repeat(64), instanceId: 'b'.repeat(64),
  configurationRevision: 1, configurationDigest: 'c'.repeat(64), layout: 'managed' as const,
});
it('persists the UUID-bound selection before exposing a new job and never downgrades v2', async () => {
  const { file, journal } = await fixture();
  const job = await journal.create(identity, id => selection(id));
  expect(job.selection?.installationId).toBe(job.id);
  expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(2);
  await journal.transition(job.id, 0, 'canceled');
  const reopened = await openInstallJournal(file);
  expect(reopened.list()[0].selection).toEqual(selection(job.id));
  await reopened.transition(job.id, 0, 'preflight');
  expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(2);
});
it('rejects a factory selection for a different UUID without publishing the job', async () => {
  const { journal } = await fixture();
  await expect(journal.create(identity, () => selection(crypto.randomUUID()))).rejects.toThrow('installation');
  expect(journal.list()).toEqual([]);
});
it('backs up the complete original v1 bytes once before adoption and keeps retry selections pinned', async () => {
  const { file, journal } = await fixture();
  const job = await journal.create(identity);
  await journal.transition(job.id, 0, 'canceled');
  const original = `  ${await readFile(file, 'utf8')}\n`;
  await writeFile(file, original);
  const reopened = await openInstallJournal(file);
  await reopened.adoptSelection(job.id, 0, selection(job.id));
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe(original);
  await reopened.transition(job.id, 0, 'preflight');
  const interrupted = await openInstallJournal(file);
  expect(interrupted.list()[0]).toMatchObject({ id: job.id, identity, attempt: 1, state: 'interrupted', selection: selection(job.id) });
  await expect(interrupted.adoptSelection(job.id, 1, { ...selection(job.id), configurationDigest: 'd'.repeat(64) })).rejects.toThrow('selection');
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe(original);
});
it('finalizes only the instance identity once and preserves release/configuration/prefix', async () => {
  const { journal, file } = await fixture();
  const job = await journal.create(identity, id => ({ ...selection(id), prefixId: id }));
  const finalized = await journal.finalizeSelection(job.id, 0, 'd'.repeat(64));
  expect(finalized.selection).toEqual({ ...selection(job.id), prefixId: job.id, instanceId: 'd'.repeat(64) });
  expect(finalized.selectionFinalized).toBe(true);
  const reopened = await openInstallJournal(file);
  await expect(reopened.finalizeSelection(job.id, 0, 'e'.repeat(64))).rejects.toThrow('finalized');
  await expect(reopened.adoptSelection(job.id, 0, { ...finalized.selection!, prefixId: crypto.randomUUID() })).rejects.toThrow('selection');
  await expect(reopened.adoptSelection(job.id, 0, { ...finalized.selection!, releaseId: 'loadkit:different' })).rejects.toThrow('selection');
});
it('preserves damaged rows without fabricating runnable identities or exposing raw values', async () => {
  const { file } = await fixture();
  const id = crypto.randomUUID();
  const damaged = { id, identity: { ...identity, gameId: null, token: 'never-expose' }, state: 'ready', attempt: 9 };
  const original = JSON.stringify({ version: 1, jobs: [damaged] }, null, 2);
  await writeFile(file, original);
  const journal = await openInstallJournal(file);
  expect(journal.list()).toEqual([]);
  expect(journal.listRecoveries()).toEqual([{ index: 0, id, code: 'damaged-record', message: expect.any(String) }]);
  expect(JSON.stringify(journal.listRecoveries())).not.toContain('never-expose');
  await expect(journal.create(identity)).rejects.toThrow('damaged');
  await expect(journal.transition(id, 9, 'preflight')).rejects.toThrow('changed');
  expect(await readFile(file, 'utf8')).toBe(original);
});
it('retains damaged rows and their original bytes while valid rows migrate', async () => {
  const { file, journal } = await fixture();
  const job = await journal.create(identity);
  const damaged = { id: crypto.randomUUID(), identity: null };
  const raw = JSON.stringify({ version: 1, jobs: [job, damaged] });
  await writeFile(file, raw);
  const reopened = await openInstallJournal(file);
  await reopened.adoptSelection(job.id, 0, selection(job.id));
  expect(JSON.parse(await readFile(file, 'utf8')).jobs[1]).toEqual(damaged);
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe(raw);
  expect((await openInstallJournal(file)).listRecoveries()).toHaveLength(1);
});
it('blocks execution for recovery jobs until an exact selection is adopted', async () => {
  const { journal } = await fixture();
  const job = await journal.create(identity);
  await journal.markRecovery(job.id, 0, { code: 'unknown-legacy-profile', message: 'Choose a supported explicit recovery path.' });
  await expect(journal.transition(job.id, 0, 'preflight')).rejects.toThrow('recovery');
  const adopted = await journal.adoptSelection(job.id, 0, selection(job.id));
  expect(adopted.recovery).toBeUndefined();
  expect((await journal.transition(job.id, 0, 'preflight')).state).toBe('preflight');
});
it('backs up pre-interruption v1 state before startup changes it', async () => {
  const { file } = await fixture();
  const original = JSON.stringify({ version: 1, jobs: [{ id: crypto.randomUUID(), identity, state: 'downloading', attempt: 4, updatedAt: new Date().toISOString() }] }, null, 2);
  await writeFile(file, original);
  const journal = await openInstallJournal(file);
  const job = journal.list()[0];
  expect(job.state).toBe('interrupted');
  await journal.adoptSelection(job.id, job.attempt, selection(job.id));
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe(original);
});

it.each(['link', 'rename'] as const)('recovers from an interrupted %s publication with complete original v1 backup', async stage => {
  const { file, journal } = await fixture();
  const job = await journal.create(identity);
  const original = await readFile(file, 'utf8');
  publicationFault[stage] = true;
  await expect(journal.adoptSelection(job.id, 0, selection(job.id))).rejects.toThrow('publication failure');
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(journal.list()[0].selection).toBeUndefined();
  const restarted = await openInstallJournal(file);
  await restarted.adoptSelection(job.id, 0, selection(job.id));
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe(original);
  expect((await openInstallJournal(file)).list()[0].selection).toEqual(selection(job.id));
});
it('fails closed if an existing backup is incomplete without replacing either file', async () => {
  const { file, journal } = await fixture();
  const job = await journal.create(identity), original = await readFile(file, 'utf8');
  await writeFile(`${file}.v1.bak`, '{incomplete');
  await expect(journal.adoptSelection(job.id, 0, selection(job.id))).rejects.toThrow();
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await readFile(`${file}.v1.bak`, 'utf8')).toBe('{incomplete');
});
it.each([{ version: 3, jobs: [] }, { version: 1, jobs: null }, { version: 2, jobs: [], token: 'wrong-envelope' }])('rejects malformed journal envelopes without confusing them with absent history', async envelope => {
  const { file } = await fixture(), raw = JSON.stringify(envelope);
  await writeFile(file, raw);
  await expect(openInstallJournal(file)).rejects.toThrow('Could not read');
  expect(await readFile(file, 'utf8')).toBe(raw);
});
it('quarantines damaged selections with safe game association and never retries them', async () => {
  const { file, journal } = await fixture();
  const job = await journal.create(identity);
  await writeFile(file, JSON.stringify({ version: 2, jobs: [{ ...job, selection: { ...selection(job.id), installationId: crypto.randomUUID() } }] }));
  const reopened = await openInstallJournal(file);
  expect(reopened.list()).toEqual([]);
  expect(reopened.listRecoveries()[0]).toMatchObject({ code: 'damaged-record', id: job.id,
    loadkitUserId: identity.loadkitUserId, storeAccountId: identity.storeAccountId, gameId: identity.gameId, name: identity.name });
  await expect(reopened.transition(job.id, 0, 'preflight')).rejects.toThrow('changed');
});
it('rejects release, configuration and instance switches for already-ready installs', async () => {
  const { file, journal } = await fixture();
  const created = await journal.create(identity, id => selection(id));
  for (const state of ['preflight', 'downloading', 'verifying', 'configuring'] as const)
    await journal.transition(created.id, state === 'preflight' ? 0 : 1, state);
  await journal.finalizeSelection(created.id, 1, 'd'.repeat(64));
  await journal.complete(created.id, 1, { kind: 'native', executable: '/games/Test/game', args: [], workingDir: '/games/Test', confidence: 'not-launched' });
  const reopened = await openInstallJournal(file), ready = reopened.list()[0];
  await expect(reopened.adoptSelection(created.id, 1, { ...ready.selection!, releaseId: 'other:native' })).rejects.toThrow('selection');
  await expect(reopened.adoptSelection(created.id, 1, { ...ready.selection!, configurationRevision: 2 })).rejects.toThrow('selection');
  await expect(reopened.finalizeSelection(created.id, 1, 'e'.repeat(64))).rejects.toThrow('finalized');
  expect(reopened.list()[0]).toEqual(ready);
});
it('re-plans only a stopped job in place, keeping its id, folder and selection and invalidating old attempts', async () => {
  const { file, journal } = await fixture();
  const other = await journal.create({ ...identity, installDir: '/games/Other', gameId: '456' });
  let job = await journal.create(identity, id => selection(id));
  const next = { ...identity, buildId: 'build-b', storeAccountId: '43' };
  // Queued and active jobs are never re-planned.
  await expect(journal.replan(job.id, job.attempt, next)).rejects.toThrow('changed');
  job = await journal.transition(job.id, job.attempt, 'preflight');
  await expect(journal.replan(job.id, job.attempt, next)).rejects.toThrow('changed');
  job = await journal.transition(job.id, job.attempt, 'failed');
  await expect(journal.replan(job.id, job.attempt - 1, next)).rejects.toThrow('changed');
  for (const changed of [{ installDir: '/games/Moved' }, { loadkitUserId: 'someone-else' }, { gameId: '999' }])
    await expect(journal.replan(job.id, job.attempt, { ...next, ...changed })).rejects.toThrow();
  await expect(journal.replan(job.id, job.attempt, { ...next, token: 'x' } as never)).rejects.toThrow();
  expect(journal.list().find(row => row.id === job.id)).toEqual(job);
  const replanned = await journal.replan(job.id, job.attempt, next);
  expect(replanned).toMatchObject({ id: job.id, state: 'queued', attempt: job.attempt + 1, identity: next, selection: job.selection });
  await expect(journal.transition(job.id, job.attempt, 'preflight')).rejects.toThrow('changed');
  const reopened = await openInstallJournal(file);
  expect(reopened.list().find(row => row.id === job.id)).toMatchObject({ identity: next, state: 'queued' });
  expect(reopened.list().find(row => row.id === other.id)).toEqual(other);
  expect((await reopened.transition(job.id, replanned.attempt, 'preflight')).attempt).toBe(replanned.attempt + 1);
});
it('refuses to re-plan while damaged records exist or while recovery is required', async () => {
  const { file, journal } = await fixture();
  let job = await journal.create(identity);
  job = await journal.transition(job.id, job.attempt, 'preflight');
  job = await journal.transition(job.id, job.attempt, 'interrupted');
  const recovering = await journal.markRecovery(job.id, job.attempt, { code: 'invalid-selection', message: 'Restore it.' });
  await expect(journal.replan(job.id, recovering.attempt, { ...identity, buildId: 'build-b' })).rejects.toThrow('recovery');
  const raw = JSON.parse(await readFile(file, 'utf8'));
  delete raw.jobs[0].recovery;
  raw.jobs.push({ id: crypto.randomUUID(), identity: { ...identity, gameId: null }, state: 'failed', attempt: 1 });
  await writeFile(file, JSON.stringify(raw));
  const damaged = await openInstallJournal(file);
  await expect(damaged.replan(job.id, job.attempt, { ...identity, buildId: 'build-b' })).rejects.toThrow('damaged');
});
async function tempFile(name: string) {
  const dir = await mkdtemp(join(tmpdir(), 'loadkit-job-test-')); dirs.push(dir);
  return join(dir, name);
}
const epicIdentity = (installDir = '/games/AlanWake2') => ({
  loadkitUserId: 'user-1', store: 'epic' as const, storeAccountId: '0123456789abcdef0123456789abcdef',
  gameId: 'dc9d2e595d0e4650b35d659f90d41059', name: 'Alan Wake 2', buildId: '1.2.10', contentPlatform: 'windows' as const,
  language: 'en', installDir, storage: { path: '/games', anchor: '/games', device: 1 },
  backendRevision: 'legendary-0.21.1', runtimeProfile: 'umu-proton-10.0-4', origin: 'adopted' as const,
});
it('stores epic identities in a store-scoped journal', async () => {
  const journal = await openInstallJournal(await tempFile('epic-jobs.json'), { store: 'epic' });
  const job = await journal.create(epicIdentity());
  expect(job.identity.store).toBe('epic');
});
it('rejects a GOG identity in the epic journal and vice versa', async () => {
  const epic = await openInstallJournal(await tempFile('epic-jobs.json'), { store: 'epic' });
  await expect(epic.create(identity)).rejects.toThrow(/another store/);
  const gog = await openInstallJournal(await tempFile('jobs.json'));
  await expect(gog.create(epicIdentity())).rejects.toThrow(/another store/);
});
it('walks the adoption states', async () => {
  const journal = await openInstallJournal(await tempFile('epic-jobs.json'), { store: 'epic' });
  let job = await journal.create(epicIdentity());
  job = await journal.transition(job.id, job.attempt, 'preflight');
  job = await journal.transition(job.id, job.attempt, 'adopting');
  job = await journal.transition(job.id, job.attempt, 'verifying');
  expect(job.state).toBe('verifying');
});
it('marks an active adoption interrupted on restart', async () => {
  const file = await tempFile('epic-jobs.json');
  const journal = await openInstallJournal(file, { store: 'epic' });
  let job = await journal.create(epicIdentity());
  job = await journal.transition(job.id, job.attempt, 'preflight');
  await journal.transition(job.id, job.attempt, 'adopting');
  const reopened = await openInstallJournal(file, { store: 'epic' });
  expect(reopened.list()[0].state).toBe('interrupted');
});
it('accepts the content-changed recovery code', async () => {
  const journal = await openInstallJournal(await tempFile('epic-jobs.json'), { store: 'epic' });
  const job = await journal.create(epicIdentity());
  const marked = await journal.markRecovery(job.id, job.attempt, { code: 'content-changed', message: 'Verify before playing.' });
  expect(marked.recovery?.code).toBe('content-changed');
});
it('leaves an existing GOG journal byte-identical when opened and listed', async () => {
  const file = await tempFile('jobs.json');
  const gog = await openInstallJournal(file);
  await gog.create(identity);
  const before = await readFile(file, 'utf8');
  await openInstallJournal(file);
  expect(await readFile(file, 'utf8')).toBe(before);
});
it('rejects replanning into the other store', async () => {
  const epic = await openInstallJournal(await tempFile('epic-jobs.json'), { store: 'epic' });
  const job = await epic.create(epicIdentity());
  await epic.transition(job.id, job.attempt, 'preflight');
  const failed = await epic.transition(job.id, 1, 'failed');
  await expect(epic.replan(failed.id, failed.attempt, { ...identity, installDir: failed.identity.installDir })).rejects.toThrow(/another store/);
});
it('rejects invalid adoption transitions', async () => {
  const journal = await openInstallJournal(await tempFile('epic-jobs.json'), { store: 'epic' });
  const job = await journal.create(epicIdentity());
  await expect(journal.transition(job.id, job.attempt, 'adopting')).rejects.toThrow('changed');
  const pre = await journal.transition(job.id, job.attempt, 'preflight');
  const adopting = await journal.transition(pre.id, pre.attempt, 'adopting');
  await expect(journal.transition(adopting.id, adopting.attempt, 'downloading')).rejects.toThrow('changed');
});
it.each([['gog', 'epic'], ['epic', 'gog']] as const)('keeps %s rows in a %s journal as damaged, verbatim, and blocks create', async (rowStore, openStore) => {
  const file = await tempFile('jobs.json');
  const writer = await openInstallJournal(file, { store: rowStore });
  await writer.create(rowStore === 'gog' ? identity : epicIdentity());
  const before = await readFile(file, 'utf8');
  const other = await openInstallJournal(file, { store: openStore });
  expect(other.list()).toEqual([]);
  expect(other.listRecoveries()).toHaveLength(1);
  expect(other.listRecoveries()[0].code).toBe('damaged-record');
  await expect(other.create(openStore === 'gog' ? { ...identity, installDir: '/games/New' } : epicIdentity('/games/New'))).rejects.toThrow(/damaged/);
  expect(await readFile(file, 'utf8')).toBe(before);
});
const launch = { kind: 'native' as const, executable: '/games/AlanWake2/AW2.exe', args: [], workingDir: '/games/AlanWake2', confidence: 'not-launched' as const };
async function readyEpic(file?: string) {
  const journal = await openInstallJournal(file ?? await tempFile('epic-jobs.json'), { store: 'epic' });
  let job = await journal.create(epicIdentity());
  job = await journal.transition(job.id, job.attempt, 'preflight');
  job = await journal.transition(job.id, job.attempt, 'adopting');
  job = await journal.transition(job.id, job.attempt, 'verifying');
  job = await journal.transition(job.id, job.attempt, 'configuring');
  job = await journal.complete(job.id, job.attempt, launch);
  return { journal, job };
}
it('beginUpdate moves a ready job back to queued with the new build', async () => {
  const { journal, job } = await readyEpic();
  const updated = await journal.beginUpdate(job.id, job.attempt, '1.2.11');
  expect(updated).toMatchObject({ state: 'queued', attempt: job.attempt + 1, identity: { buildId: '1.2.11' } });
  expect(updated.launch).toBeUndefined();
  const next = await journal.transition(updated.id, updated.attempt, 'preflight');
  expect(next.state).toBe('preflight');
});
it('beginUpdate refuses a job that is not ready', async () => {
  const journal = await openInstallJournal(await tempFile('epic-jobs.json'), { store: 'epic' });
  const queued = await journal.create(epicIdentity());
  await expect(journal.beginUpdate(queued.id, queued.attempt, '1.2.11')).rejects.toThrow('changed');
});
it('beginUpdate refuses a ready job that needs recovery or a stale attempt', async () => {
  const { journal, job } = await readyEpic();
  await expect(journal.beginUpdate(job.id, job.attempt + 5, '1.2.11')).rejects.toThrow('changed');
  const marked = await journal.markRecovery(job.id, job.attempt, { code: 'content-changed', message: 'Verify before playing.' });
  await expect(journal.beginUpdate(marked.id, marked.attempt, '1.2.11')).rejects.toThrow('requires recovery');
});

const umuLaunch = { kind: 'umu' as const, executable: '/games/AlanWake2/AW2.exe', args: [], workingDir: '/games/AlanWake2', confidence: 'not-launched' as const,
  runnerPath: '/rt/umu', runnerSha256: 'a'.repeat(64), protonPath: '/rt/proton', protonSha256: 'b'.repeat(64), prefixPath: '/games/AlanWake2.loadkit-prefix',
  dataRoot: '/rt/d', cacheRoot: '/rt/c', configurationHash: 'c'.repeat(64) };
async function readyManaged() {
  const journal = await openInstallJournal(await tempFile('switch-jobs.json'), { store: 'epic' });
  const prefixId = crypto.randomUUID();
  let job = await journal.create(epicIdentity(), id => ({ ...selection(id), releaseId: 'loadkit:old', prefixId }));
  job = await journal.transition(job.id, job.attempt, 'preflight');
  job = await journal.transition(job.id, job.attempt, 'adopting');
  job = await journal.transition(job.id, job.attempt, 'verifying');
  job = await journal.transition(job.id, job.attempt, 'configuring');
  job = await journal.complete(job.id, job.attempt, umuLaunch);
  return { journal, job, prefixId };
}
const next = (job: { id: string; selection?: Omit<ReturnType<typeof selection>, 'layout'> & { layout: 'managed' | 'legacy'; prefixId?: string } }, patch: object = {}) =>
  ({ ...job.selection!, generation: 2, releaseId: 'loadkit:new', manifestDigest: 'd'.repeat(64), ...patch });
it('switchSelection swaps selection and launch atomically, follows the identity profile and resets finalization', async () => {
  const { journal, job } = await readyManaged();
  const launch2 = { ...umuLaunch, protonPath: '/rt/proton2' };
  const switched = await journal.switchSelection(job.id, job.attempt, next(job), launch2);
  expect(switched).toMatchObject({ state: 'ready', attempt: job.attempt + 1, selection: { generation: 2, releaseId: 'loadkit:new' },
    selectionFinalized: false, launch: { protonPath: '/rt/proton2' }, identity: { runtimeProfile: 'loadkit:new' } });
  expect(Object.keys(switched.identity)).toEqual(Object.keys(job.identity));
  expect(journal.list()[0]).toEqual(switched);
});
it.each([
  ['wrong generation', { generation: 3 }], ['same generation', { generation: 1 }],
  ['different prefix', { prefixId: crypto.randomUUID() }], ['legacy layout', { layout: 'legacy' as const }],
])('switchSelection refuses %s and writes nothing', async (_name, patch) => {
  const { journal, job } = await readyManaged();
  await expect(journal.switchSelection(job.id, job.attempt, next(job, patch), umuLaunch)).rejects.toThrow();
  expect(journal.list()[0]).toEqual(job);
});
it('switchSelection refuses another installation id, a stale attempt, non-ready and recovery jobs', async () => {
  const { journal, job } = await readyManaged();
  await expect(journal.switchSelection(job.id, job.attempt, next(job, { installationId: crypto.randomUUID() }), umuLaunch)).rejects.toThrow();
  await expect(journal.switchSelection(job.id, job.attempt + 1, next(job), umuLaunch)).rejects.toThrow('changed');
  const marked = await journal.markRecovery(job.id, job.attempt, { code: 'content-changed', message: 'Verify before playing.' });
  await expect(journal.switchSelection(marked.id, marked.attempt, next(job), umuLaunch)).rejects.toThrow('changed');
  const queued = await readyManaged();
  const updating = await queued.journal.beginUpdate(queued.job.id, queued.job.attempt, '1.2.11');
  await expect(queued.journal.switchSelection(updating.id, updating.attempt, next(queued.job), umuLaunch)).rejects.toThrow('changed');
});
