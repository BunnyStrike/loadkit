import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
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
