// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createManagedAccess } from './access';
import type { InstallJob } from './journal';
import type { RunnerService } from '../runtime/service';

function fixture() {
  let token = 'private-session', epoch = 1, locked = false;
  const job = { id: 'job', state: 'ready', identity: { loadkitUserId: 'owner', storeAccountId: '42', gameId: '123', installDir: '/games/a' },
    selection: {}, launch: { kind: 'umu' } } as InstallJob;
  const facts = { integrity: 'intact', dependencyStatus: 'resolved', runnerVersion: '10.0-4' };
  const d = { auth: { getToken: () => token, getSession: async () => ({ userId: 'owner' }) },
    local: { getEpoch: () => epoch, getLibrary: async () => ({ connection: { userId: '42', status: 'ready' }, games: [{ appId: '123' }] }) },
    readyJob: vi.fn(() => job as InstallJob | undefined),
    runner: { planLaunch: vi.fn(async () => { expect(locked).toBe(true); return {}; }), inspectInstallation: vi.fn(async () => facts),
      processes: { withMutation: async (_id: string, operation: () => Promise<unknown>) => { locked = true; try { return await operation(); } finally { locked = false; } } },
    } as unknown as RunnerService,
  };
  return { d, job, facts, access: createManagedAccess(d as never), changeToken: () => { token = 'other'; }, changeEpoch: () => { epoch++; }, isLocked: () => locked };
}
it('returns a final synchronous launch guard that refuses changed sessions and GOG epochs', async () => {
  const f = fixture();
  const guard = await f.access.authorize(f.job); guard(); f.changeToken(); expect(guard).toThrow('account');
  const g = fixture(); const epochGuard = await g.access.authorize(g.job); g.changeEpoch(); expect(epochGuard).toThrow('account');
});
it('refuses a mismatched account or missing owned game before authorizing launch', async () => {
  const f = fixture(); f.d.local.getLibrary = async () => ({ connection: { userId: '99', status: 'ready' }, games: [] });
  await expect(f.access.authorize(f.job)).rejects.toThrow('account');
});
it('validates managed account and runner under mutation lease and never falls through absent GOG installs', async () => {
  const f = fixture(); let wrote = false;
  await f.access.withMutation('gog:123', async () => { expect(f.isLocked()).toBe(true); wrote = true; });
  expect(wrote).toBe(true); wrote = false;
  f.d.readyJob.mockReturnValue(undefined);
  await expect(f.access.withMutation('gog:123', async () => { wrote = true; })).rejects.toThrow('installation');
  expect(wrote).toBe(false);
  await f.access.withMutation('steam:123', async () => { expect(f.isLocked()).toBe(false); wrote = true; });
  expect(wrote).toBe(true);
});
it('supplies runner facts only for intact resolved observations and matching trusted install path', async () => {
  const f = fixture(), install = { store: 'gog' as const, appId: '123', installDir: '/games/a', name: 'game' };
  expect(await f.access.runtimeFacts(install)).toEqual({ runner: 'proton', runnerVersion: '10.0-4' });
  f.facts.dependencyStatus = 'drifted'; expect(await f.access.runtimeFacts(install)).toEqual({ runner: 'unknown' });
  f.facts.dependencyStatus = 'unresolved'; expect(await f.access.runtimeFacts(install)).toEqual({ runner: 'unknown' });
  f.facts.dependencyStatus = 'resolved'; f.facts.integrity = 'damaged'; expect(await f.access.runtimeFacts(install)).toEqual({ runner: 'unknown' });
  expect(await f.access.runtimeFacts({ ...install, installDir: '/forged' })).toEqual({ runner: 'unknown' });
});

it('scopes real recipe backups and revert to the locked installation across accounts owning the same game', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const { applyRecipe, revertRecipe } = await import('../apply/index');
  const { readJournal } = await import('../apply/journal');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loadkit-recipe-scope-'));
  try {
    const f = fixture(), a = path.join(root, 'a'), b = path.join(root, 'b');
    fs.mkdirSync(a); fs.mkdirSync(b); fs.writeFileSync(path.join(a, 'options.ini'), 'VSync=1\n'); fs.writeFileSync(path.join(b, 'options.ini'), 'VSync=2\n');
    const journal = { userDataDir: root, fs };
    const recipe = { id: 'fix', title: 'Fix', category: 'fix', riskClass: 'standard', appliesTo: [], provenance: [], verifiedOn: [], steps: [
      { kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' },
    ] };
    const deps = { exists: fs.existsSync, readFile: (p: string) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null,
      readFileBytes: (p: string) => fs.existsSync(p) ? fs.readFileSync(p) : null,
      writeFileBytes: fs.writeFileSync, writeFile: fs.writeFileSync, deleteFile: (p: string) => fs.rmSync(p, { force: true }),
      mkdirSync: fs.mkdirSync, rename: fs.renameSync, fetch: vi.fn(), sha256: () => 'a'.repeat(64), journal, now: () => new Date().toISOString() };
    f.job.id = 'install-a'; f.job.identity.installDir = a;
    const apply = () => f.access.withMutation('gog:123', async context => {
      await context!.beforeWrite(); return applyRecipe(recipe, { installDir: f.job.identity.installDir }, { ...deps, gameKey: context!.journalKey });
    });
    expect((await apply()).ok).toBe(true);
    const keyA = readJournal(journal)[0].gameKey;
    f.job.id = 'install-b'; f.job.identity.installDir = b; f.job.identity.loadkitUserId = 'second-owner'; f.job.identity.storeAccountId = '99';
    f.d.auth.getSession = async () => ({ userId: 'second-owner' }); f.d.local.getLibrary = async () => ({ connection: { userId: '99', status: 'ready' }, games: [{ appId: '123' }] });
    expect((await apply()).ok).toBe(true);
    const records = readJournal(journal); expect(records).toHaveLength(2);
    expect(records[1].gameKey).not.toBe(keyA); expect(records[1].backups.map(item => item.path)).toEqual([path.join(b, 'options.ini')]);
    await f.access.withMutation('gog:123', async context => { await context!.beforeWrite(); return revertRecipe('fix', { ...deps, gameKey: context!.journalKey }); });
    expect(fs.readFileSync(path.join(a, 'options.ini'), 'utf8')).toContain('VSync=0');
    expect(fs.readFileSync(path.join(b, 'options.ini'), 'utf8')).toBe('VSync=2\n');
    expect(readJournal(journal).map(row => row.gameKey)).toEqual([keyA]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('refuses legacy unscoped GOG recipe history without calling a writer', async () => {
  const f = fixture(), write = vi.fn(async () => {});
  const access = createManagedAccess({ ...f.d, hasUnscopedRecipeHistory: () => true } as never);
  await expect(access.withMutation('gog:123', write)).rejects.toThrow('legacy recipe');
  expect(write).not.toHaveBeenCalled();
});

function epicFixture() {
  const f = fixture();
  f.job.identity = { ...f.job.identity, store: 'epic', gameId: 'dc9d2e595d0e4650b35d659f90d41059', storeAccountId: 'acct', installDir: '/games/epic' } as never;
  const epic = { local: { getEpoch: () => 1, getLibrary: async () => ({ connection: { userId: 'acct', status: 'ready' }, games: [{ appId: 'dc9d2e595d0e4650b35d659f90d41059' }] }) },
    readyJob: vi.fn((_id: string, _owner?: string) => f.job as InstallJob | undefined) };
  const gogLocal = vi.fn(f.d.local.getLibrary);
  f.d.local.getLibrary = gogLocal as never;
  return { ...f, epic, gogLocal, access: createManagedAccess({ ...f.d, epic } as never) };
}
it('accepts managed epic keys and scopes their recipe journal', async () => {
  const f = epicFixture(); let seen = '';
  await f.access.withMutation('epic:dc9d2e595d0e4650b35d659f90d41059', async context => { expect(f.isLocked()).toBe(true); seen = context!.journalKey; });
  expect(seen).toBe('epic:dc9d2e595d0e4650b35d659f90d41059:installation:job');
  expect(f.epic.readyJob).toHaveBeenCalledWith('dc9d2e595d0e4650b35d659f90d41059', 'owner');
  expect(f.gogLocal).not.toHaveBeenCalled(); // routed to the Epic account, never the GOG one
  expect(await f.access.journalKey('epic:dc9d2e595d0e4650b35d659f90d41059', { store: 'epic', appId: 'dc9d2e595d0e4650b35d659f90d41059', name: 'x', installDir: '/games/epic' }))
    .toBe(seen);
  await expect(f.access.journalKey('epic:dc9d2e595d0e4650b35d659f90d41059', { store: 'epic', appId: 'dc9d2e595d0e4650b35d659f90d41059', name: 'x', installDir: '/forged' }))
    .rejects.toThrow('changed');
});
it('rejects a malformed epic key, but runs a Heroic-only (no managed job) Epic game unscoped', async () => {
  const f = epicFixture(), write = vi.fn(async (_context?: unknown) => {});
  for (const key of ['epic:-x', 'epic:', 'epic:../x', 'epic:a b']) await expect(f.access.withMutation(key, write)).rejects.toThrow('could not be confirmed');
  expect(write).not.toHaveBeenCalled();
  f.epic.readyJob.mockReturnValue(undefined);
  await f.access.withMutation('epic:dc9d2e595d0e4650b35d659f90d41059', write);
  expect(write).toHaveBeenLastCalledWith(); // no mutation context: the plain, unscoped path
  const withoutEpic = createManagedAccess(f.d as never);
  await withoutEpic.withMutation('epic:dc9d2e595d0e4650b35d659f90d41059', write);
  expect(write).toHaveBeenCalledTimes(2);
  expect(f.isLocked()).toBe(false);
});
it('keeps recipe apply, status and revert working for a Heroic-only Epic game under its plain key', async () => {
  const { createQualifiedRecipeService } = await import('../apply/qualified-service');
  const f = epicFixture(); f.epic.readyJob.mockReturnValue(undefined);
  const app = 'dc9d2e595d0e4650b35d659f90d41059', install = { store: 'epic' as const, appId: app, name: 'AW2', installDir: '/heroic/aw2' };
  expect(await f.access.journalKey(`epic:${app}`, install)).toBe(`epic:${app}`);
  const p = { store: 'epic', appId: app, os: 'linux', arch: 'x64', launcher: 'heroic', runner: 'independent', executable: 'g.exe', sha256: 'a'.repeat(64), checkedOn: '2026-09-13', evidence: 'https://example.com/t', observed: 'ok' };
  const recipe = { id: 'fix', title: 'Fix', category: 'patch', provenance: [], verifiedOn: [], riskClass: 'standard', appliesTo: ['generic-desktop'], qualification: { version: 1, profiles: [p] }, steps: [{ kind: 'archive' }] } as never;
  const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
  const status = vi.fn(async () => ({ applied: true, canRevert: true, installState: 'installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }));
  const service = createQualifiedRecipeService({ installed: () => [install], games: async () => [{ id: 'g', name: 'AW2', art: {}, epicId: app, recipes: [recipe] }] as never,
    environment: () => ({ os: 'linux', arch: 'x64', deviceClass: 'generic-desktop' }), fingerprint: async () => 'a'.repeat(64),
    plan: () => ({ planned: [], refused: [], manual: [] }), status, apply, withMutation: f.access.withMutation, journalKey: f.access.journalKey,
    runtimeFacts: f.access.runtimeFacts, isManaged: () => false });
  const request = { recipe, gameKey: `epic:${app}`, installDir: '/heroic/aw2' };
  const applied = await service.apply(request); expect(applied).toMatchObject({ ok: true });
  expect(apply).toHaveBeenCalledWith(recipe, install, `epic:${app}`, undefined, expect.anything());
  await expect(service.status(request)).resolves.toMatchObject({ applied: true, canRevert: true });
  expect(status).toHaveBeenCalledWith(recipe, install, `epic:${app}`);
  // loadkit:revertRecipe runs through withMutation and falls back to the plain key when there is no context.
  let revertKey = '';
  await f.access.withMutation(`epic:${app}`, async context => { revertKey = context?.journalKey ?? `epic:${app}`; });
  expect(revertKey).toBe(`epic:${app}`);
});
it('refuses recipes on a held, recovering or not-ready managed Epic job instead of running them unscoped', async () => {
  const f = epicFixture(), write = vi.fn(async (_context?: unknown) => {});
  const app = 'dc9d2e595d0e4650b35d659f90d41059', install = { store: 'epic' as const, appId: app, name: 'x', installDir: '/games/epic' };
  const hasJob = vi.fn((_app: string, _owner?: string) => true);
  const access = createManagedAccess({ ...f.d, epic: { ...f.epic, readyJob: () => undefined, hasJob } } as never);
  await expect(access.withMutation(`epic:${app}`, write)).rejects.toThrow('could not be confirmed');
  await expect(access.journalKey(`epic:${app}`, install)).rejects.toThrow('could not be confirmed');
  expect(write).not.toHaveBeenCalled(); expect(hasJob).toHaveBeenCalledWith(app, 'owner');
  hasJob.mockReturnValue(false); // none, or only canceled: Heroic's game
  await access.withMutation(`epic:${app}`, write); expect(write).toHaveBeenCalledTimes(1);
  expect(await access.journalKey(`epic:${app}`, install)).toBe(`epic:${app}`);
});
it('resolves the owner offline when getSession rejects, so Heroic-only recipes keep working', async () => {
  const f = epicFixture(), write = vi.fn(async (_context?: unknown) => {});
  f.d.auth.getSession = async () => { throw new Error('offline'); };
  (f.epic.local as any).resolveOwner = async () => 'owner';
  f.epic.readyJob.mockImplementation((_a: string, owner?: string) => owner === 'owner' ? undefined : undefined);
  const access = createManagedAccess({ ...f.d, epic: f.epic } as never);
  await access.withMutation('epic:dc9d2e595d0e4650b35d659f90d41059', write); // Heroic-only, still no throw
  expect(write).toHaveBeenCalledTimes(1);
  expect(f.epic.readyJob).toHaveBeenCalledWith('dc9d2e595d0e4650b35d659f90d41059', 'owner'); // owner came from resolveOwner
});
it('supplies runtime facts for a managed Epic install and authorizes against the Epic account', async () => {
  const f = epicFixture(), install = { store: 'epic' as const, appId: 'dc9d2e595d0e4650b35d659f90d41059', installDir: '/games/epic', name: 'x' };
  expect(await f.access.runtimeFacts(install)).toEqual({ runner: 'proton', runnerVersion: '10.0-4' });
  expect(await f.access.runtimeFacts({ ...install, installDir: '/forged' })).toEqual({ runner: 'unknown' });
  expect(f.gogLocal).not.toHaveBeenCalled();
  f.epic.local.getLibrary = async () => ({ connection: { userId: 'someone-else', status: 'ready' }, games: [] });
  expect(await f.access.runtimeFacts(install)).toEqual({ runner: 'unknown' });
});
it('authorizes an offline Epic launch with no session by the stored-account owner, and refuses a different owner', async () => {
  const f = epicFixture(); f.d.auth.getSession = async () => null as never;
  f.epic.local.getLibrary = async () => ({ connection: { userId: 'acct', status: 'error' }, games: [{ appId: 'dc9d2e595d0e4650b35d659f90d41059' }] });
  await expect(f.access.authorize(f.job, { offline: true })).rejects.toThrow('account'); // no owner known
  (f.epic.local as any).resolveOwner = async () => 'someone-else';
  await expect(f.access.authorize(f.job, { offline: true })).rejects.toThrow('account');
  (f.epic.local as any).resolveOwner = async () => 'owner';
  expect(await f.access.authorize(f.job, { offline: true })).toBeTypeOf('function');
  await expect(f.access.authorize(f.job)).rejects.toThrow('account'); // online launches still need the live session
});
it('lets an offline Epic launch accept a stale library status but never an expired one', async () => {
  const f = epicFixture(); const library = (status: string) => async () => ({ connection: { userId: 'acct', status }, games: [{ appId: 'dc9d2e595d0e4650b35d659f90d41059' }] });
  f.epic.local.getLibrary = library('error');
  await expect(f.access.authorize(f.job)).rejects.toThrow('account');
  expect(await f.access.authorize(f.job, { offline: true })).toBeTypeOf('function');
  f.epic.local.getLibrary = library('expired');
  await expect(f.access.authorize(f.job, { offline: true })).rejects.toThrow('account');
});
