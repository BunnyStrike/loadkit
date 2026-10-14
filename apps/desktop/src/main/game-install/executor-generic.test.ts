// @vitest-environment node
import { lstat, mkdtemp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { claimAdoptedFolder, createInstallExecutor } from './executor';
import { openInstallJournal } from './journal';

async function adoptedJob(origin: 'adopted' | 'download' = 'adopted') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lk-adopt-')));
  const installDir = join(root, 'AlanWake2'); await mkdir(installDir);
  const journal = await openInstallJournal(join(root, 'epic-jobs.json'), { store: 'epic' });
  const job = await journal.create({ loadkitUserId: 'u', store: 'epic', storeAccountId: '0'.repeat(32), gameId: 'dc9d2e595d0e4650b35d659f90d41059',
    name: 'Alan Wake 2', buildId: '1.2.10', contentPlatform: 'windows', language: 'en', installDir,
    storage: { path: root, anchor: root, device: 1 }, backendRevision: 'legendary-0.21.1', runtimeProfile: 'p', origin });
  return { root, installDir, journal, job };
}
const lease = () => ({ assertCurrent: vi.fn(), release: vi.fn() });

describe('createInstallExecutor', () => {
  it('runs the adoption path without preparing a new folder', async () => {
    const { journal, job, installDir } = await adoptedJob();
    const steps = { authorize: vi.fn(async () => lease()), checkPlan: vi.fn(), recover: vi.fn(async () => {}),
      requiredBytes: vi.fn(async () => null), fetch: { state: 'adopting' as const, run: vi.fn(async () => {}) },
      verifyAndConfigure: vi.fn(async () => ({ kind: 'native' as const, executable: '/x', args: [], workingDir: '/', confidence: 'not-launched' as const })) };
    const done = await createInstallExecutor({ journal, steps, safeError: () => false }).start(job.id, 'u');
    expect(done.state).toBe('ready');
    expect(steps.fetch.run).toHaveBeenCalledOnce();
    await expect(lstat(join(installDir, '.loadkit-install.json'))).rejects.toThrow(/ENOENT/);
  });
  it('maps a failing step to failed and releases the lease', async () => {
    const { journal, job } = await adoptedJob();
    const l = lease();
    const steps = { authorize: async () => l, checkPlan: () => {}, recover: async () => {}, requiredBytes: async () => null,
      fetch: { state: 'adopting' as const, run: async () => { throw new Error('boom'); } }, verifyAndConfigure: vi.fn() };
    await expect(createInstallExecutor({ journal, steps, safeError: () => false }).start(job.id, 'u')).rejects.toThrow(/could not finish/);
    expect(journal.list()[0].state).toBe('failed');
    expect(l.release).toHaveBeenCalled();
  });
  it('uses the injected cancelled error when stopped', async () => {
    const { journal, job } = await adoptedJob();
    const stopped = new Error('custom stop');
    const steps = { authorize: (_job: unknown, signal: AbortSignal) => new Promise<ReturnType<typeof lease>>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
      checkPlan: () => {}, recover: async () => {}, requiredBytes: async () => null,
      fetch: { state: 'adopting' as const, run: async () => {} }, verifyAndConfigure: vi.fn() };
    const executor = createInstallExecutor({ journal, steps, safeError: () => false, cancelledError: () => stopped });
    const outcome = executor.start(job.id, 'u').catch(e => e);
    await vi.waitFor(() => expect(journal.list()[0].state).toBe('preflight'));
    await executor.cancel(job.id);
    expect(await outcome).toBe(stopped);
    expect(journal.list()[0].state).toBe('canceled');
  });
});

describe('claimAdoptedFolder', () => {
  it('writes a marker into an unmarked existing folder', async () => {
    const { installDir, job } = await adoptedJob();
    await claimAdoptedFolder(job);
    expect(JSON.parse(await readFile(join(installDir, '.loadkit-install.json'), 'utf8')).id).toBe(job.id);
  });
  it('accepts its own marker again (re-adoption)', async () => {
    const { job } = await adoptedJob();
    await claimAdoptedFolder(job);
    await expect(claimAdoptedFolder(job)).resolves.toBeUndefined();
  });
  it('refuses a folder marked by another job', async () => {
    const { installDir, job } = await adoptedJob();
    const marker = join(installDir, '.loadkit-install.json'), foreign = JSON.stringify({ id: 'other', identity: {} });
    await writeFile(marker, foreign);
    await expect(claimAdoptedFolder(job)).rejects.toThrow(/another installation/);
    expect(await readFile(marker, 'utf8')).toBe(foreign);
  });
  it('refuses a download-origin job and never creates the folder', async () => {
    const { job } = await adoptedJob('download');
    await expect(claimAdoptedFolder(job)).rejects.toThrow(/Only an adopted installation/);
    const missing = await adoptedJob();
    const gone = { ...missing.job, identity: { ...missing.job.identity, installDir: join(missing.root, 'Nope') } };
    await expect(claimAdoptedFolder(gone)).rejects.toThrow();
    await expect(lstat(gone.identity.installDir)).rejects.toThrow(/ENOENT/);
  });
});

describe('createInstallExecutor fetch resolution', () => {
  it('resolves a function fetch per job at attempt time', async () => {
    const { journal, job } = await adoptedJob();
    const run = vi.fn(async () => {});
    const pick = vi.fn(() => ({ state: 'adopting' as const, run }));
    const steps = { authorize: vi.fn(async () => lease()), checkPlan: vi.fn(), recover: vi.fn(async () => {}),
      requiredBytes: vi.fn(async () => null), fetch: pick,
      verifyAndConfigure: vi.fn(async () => ({ kind: 'native' as const, executable: '/x', args: [], workingDir: '/', confidence: 'not-launched' as const })) };
    const done = await createInstallExecutor({ journal, steps, safeError: () => false }).start(job.id, 'u');
    expect(done.state).toBe('ready');
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ id: job.id }));
    expect(run).toHaveBeenCalledOnce();
  });
});
