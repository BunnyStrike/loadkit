// @vitest-environment node
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { createManagedAccess } from '../game-install/access';
import type { InstallJob } from '../game-install/journal';
import type { RunnerService } from '../runtime/service';
import type { RecipeEntry } from '../../shared/types';
import { createQualifiedRecipeService } from './qualified-service';
import { applyRecipe, recipeApplyStatus, revertRecipe, type ApplyDeps } from './index';
import { readJournal } from './journal';

function zip() {
  const name = Buffer.from('patch.dll'), original = Buffer.from('new patch'), body = deflateRawSync(original);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(body.length, 18); local.writeUInt32LE(original.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(body.length, 20); central.writeUInt32LE(original.length, 24); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}
type Change = 'drifted' | 'unresolved' | 'drive' | 'account' | 'build' | 'none';
function fixture(kind: 'artifact' | 'archive' = 'artifact', change: Change = 'none', phase: 'fetch' | 'body' = 'body', independent = false) {
  let changed = false;
  let mutationHook: (path: string) => void = () => {};
  const files = new Map<string, Buffer>([['/games/a/patch.dll', Buffer.from('original patch')], ['/games/a/options.ini', Buffer.from('VSync=1\n')]]);
  const events: string[] = [];
  const bytes = kind === 'archive' ? zip() : Buffer.from('new patch');
  const sha256 = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  const job = { id: 'installation-a', state: 'ready', selection: {}, launch: { kind: 'umu' }, identity: { loadkitUserId: 'owner', storeAccountId: '42', gameId: '123', installDir: '/games/a' } } as InstallJob;
  const access = createManagedAccess({ auth: { getToken: () => changed && change === 'account' ? 'other' : 'token', getSession: async () => ({ userId: 'owner' }) },
    local: { getEpoch: () => 1, getLibrary: async () => ({ connection: { userId: '42', status: 'ready' }, games: [{ appId: '123' }] }) }, readyJob: () => job,
    runner: { planLaunch: async () => { if (changed && change === 'drive') throw new Error('The game drive has changed.'); return {}; },
      inspectInstallation: async () => ({ integrity: 'intact', dependencyStatus: changed && ['drifted', 'unresolved'].includes(change) ? change : 'resolved', runnerVersion: changed && ['drifted', 'unresolved'].includes(change) ? undefined : '10.0-4' }),
      processes: { withMutation: async <T>(_id: string, operation: () => Promise<T>) => operation() },
    } as unknown as RunnerService,
  });
  const recipe: RecipeEntry = { id: 'fix', title: 'Fix', category: 'patch', provenance: [], verifiedOn: [], riskClass: 'standard', appliesTo: ['generic-desktop'],
    qualification: { version: 1, profiles: [{ store: 'gog', appId: '123', os: 'linux', arch: 'x64', launcher: 'loadkit', runner: independent ? 'independent' : 'proton',
      ...(!independent ? { runnerVersion: '10.0-4' } : {}), executable: 'game.exe', sha256: 'a'.repeat(64), checkedOn: '2026-09-13', evidence: 'https://example.com/test', observed: 'Tested' }] },
    steps: [{ kind, artifactDest: kind === 'archive' ? '.' : 'patch.dll', artifact: { name: 'patch', originUrl: 'https://example.com/patch', sha256: sha256(bytes) } }] };
  const journal = { userDataDir: '/data', fs: { existsSync: (p: string) => files.has(p), readFileSync: (p: string) => files.get(p)!,
    writeFileSync: (p: string, b: Buffer) => { files.set(p, Buffer.from(b)); }, mkdirSync: () => {}, rmSync: (p: string) => { files.delete(p); } } };
  const write = (p: string, b: Buffer | string) => { events.push(`write:${p}`); files.set(p, Buffer.from(b)); mutationHook(p); };
  const deps: ApplyDeps = { gameKey: 'gog:123:installation:installation-a', now: () => new Date().toISOString(), journal,
    exists: p => files.has(p), readFile: p => files.get(p)?.toString() ?? null, readFileBytes: p => files.get(p) ?? null,
    writeFile: write, writeFileBytes: write, deleteFile: p => { events.push(`delete:${p}`); files.delete(p); }, mkdirSync: p => { events.push(`mkdir:${p}`); },
    rename: (a, b) => { events.push(`rename:${b}`); files.set(b, files.get(a)!); files.delete(a); mutationHook(b); }, sha256,
    fetch: async url => { await Promise.resolve(); if (phase === 'fetch') changed = true; return { ok: true, status: 200, url,
      arrayBuffer: async () => { await Promise.resolve(); if (phase === 'body') changed = true; return Uint8Array.from(bytes).buffer; } }; },
  };
  const fingerprint = vi.fn(async () => changed && change === 'build' ? 'b'.repeat(64) : 'a'.repeat(64));
  const service = createQualifiedRecipeService({ ...access,
    installed: () => [{ store: 'gog', appId: '123', name: 'Game', installDir: '/games/a' }], games: async () => [{ id: 'game', name: 'Game', art: {}, gogId: '123', recipes: [recipe] }],
    environment: () => ({ os: 'linux', arch: 'x64', deviceClass: 'generic-desktop' }), fingerprint,
    alreadyApplied: async () => false, plan: () => ({ planned: [], refused: [], manual: [] }),
    status: async () => ({ applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: true }),
    apply: (recipe, install, gameKey, context) => applyRecipe(recipe, { installDir: install.installDir }, { ...deps, gameKey, authority: context }),
  });
  return { files, events, deps, journal, recipe, fingerprint, access, service,
    request: { recipe, gameKey: 'gog:123', installDir: '/games/a' }, change: () => { changed = true; }, reset: () => { changed = false; },
    onMutation: (hook: typeof mutationHook) => { mutationHook = hook; } };
}

for (const kind of ['artifact', 'archive'] as const) for (const change of ['drifted', 'unresolved', 'drive', 'account', 'build'] as const) for (const phase of ['fetch', 'body'] as const) {
  it(`leaves all game paths untouched after ${change} during ${kind} ${phase}`, async () => {
    const f = fixture(kind, change, phase);
    expect(await f.service.apply(f.request)).toMatchObject({ ok: false });
    expect(f.events).toEqual([]);
    expect(f.files.get('/games/a/patch.dll')?.toString()).toBe('original patch');
    expect(readJournal(f.journal)).toEqual([]);
  });
}
for (const kind of ['artifact', 'archive'] as const) for (const change of ['drifted', 'unresolved'] as const) {
  it(`allows independent ${kind} with ${change} dependencies after preparation and fingerprints twice total`, async () => {
    const f = fixture(kind, change, 'body', true);
    expect(await f.service.apply(f.request)).toMatchObject({ ok: true });
    expect(f.files.get('/games/a/patch.dll')?.toString()).toBe('new patch');
    expect(f.fingerprint).toHaveBeenCalledTimes(2);
  });
}
it('replans config edits from current contents after preparing all downloads', async () => {
  const f = fixture();
  f.recipe.steps.unshift({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' });
  const fetch = f.deps.fetch;
  f.deps.fetch = async url => { expect(f.events).toEqual([]); f.files.set('/games/a/options.ini', Buffer.from('VSync=1\nUserSetting=keep\n')); return fetch(url); };
  expect(await f.service.apply(f.request)).toMatchObject({ ok: true });
  expect(f.files.get('/games/a/options.ini')?.toString()).toContain('UserSetting=keep');
  expect(readJournal(f.journal)[0].backups.find(b => b.path.endsWith('options.ini'))?.base64).toBe(Buffer.from('VSync=1\nUserSetting=keep\n').toString('base64'));
});
for (const lost of ['drive', 'account'] as const) it(`preserves recovery information and refuses blind restoration after earlier mutation loses ${lost} authority`, async () => {
  const f = fixture('artifact', lost);
  // This case loses authority only at the first real write, not during network preparation.
  f.deps.fetch = async url => ({ ok: true, status: 200, url, arrayBuffer: async () => Uint8Array.from(Buffer.from('new patch')).buffer });
  f.recipe.steps.unshift({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' });
  f.onMutation(path => { if (path.endsWith('options.ini')) { f.change(); throw new Error('write failed after changing content'); } });
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false, recoveryNeeded: true, reason: expect.stringContaining('recovery') });
  expect(f.events).toEqual(['write:/games/a/options.ini']);
  expect(f.files.get('/games/a/options.ini')?.toString()).toContain('VSync=0');
  expect(readJournal(f.journal)[0]).toMatchObject({ recovery: expect.anything(), backups: expect.arrayContaining([{ path: '/games/a/options.ini', base64: Buffer.from('VSync=1\n').toString('base64') }]) });
  f.reset(); f.onMutation(() => {}); const count = f.events.length;
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false, recoveryNeeded: true });
  expect(await revertRecipe('fix', f.deps)).toMatchObject({ ok: false });
  expect((await recipeApplyStatus(f.recipe, { ...f.deps, facts: { installDir: '/games/a' }, archiveManifest: async () => null })).canRevert).toBe(false);
  expect(f.events).toHaveLength(count);
});
it('restores only attempted targets after a later synchronous failure when authority remains valid', async () => {
  const f = fixture();
  f.recipe.steps.unshift({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' });
  f.recipe.steps.push({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'untouched.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' });
  f.files.set('/games/a/untouched.ini', Buffer.from('VSync=1\n'));
  let failed = false;
  f.onMutation(path => { if (!failed && path.endsWith('patch.dll')) { failed = true; throw new Error('write failed'); } });
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false });
  expect(f.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
  expect(f.files.get('/games/a/patch.dll')?.toString()).toBe('original patch');
  expect(f.events.filter(value => value.includes('untouched.ini'))).toEqual([]);
  expect(readJournal(f.journal)).toEqual([]);
});
it('refuses the first game mutation when write-ahead backups cannot be verified on disk', async () => {
  const f = fixture(); f.journal.fs.writeFileSync = () => {};
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false });
  expect(f.events).toEqual([]);
});
it('finishes archive verification before the final runtime check', async () => {
  const f = fixture('archive', 'drifted');
  f.deps.fetch = async url => ({ ok: true, status: 200, url, arrayBuffer: async () => Uint8Array.from(zip()).buffer });
  const hash = f.deps.sha256;
  f.deps.sha256 = bytes => { f.change(); return hash(bytes); };
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false });
  expect(f.events).toEqual([]);
});
it('does not write an earlier config when a later prepared download fails', async () => {
  const f = fixture();
  f.recipe.steps.unshift({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' });
  f.deps.fetch = async () => { throw new Error('Download failed'); };
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false });
  expect(f.events).toEqual([]);
});
it('stops restoration immediately when account authority changes during cleanup', async () => {
  const f = fixture('artifact', 'account');
  f.deps.fetch = async url => ({ ok: true, status: 200, url, arrayBuffer: async () => Uint8Array.from(Buffer.from('new patch')).buffer });
  f.recipe.steps.unshift({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' });
  let restoring = false;
  f.onMutation(path => {
    if (path.endsWith('patch.dll')) { restoring = true; throw new Error('write failed'); }
    if (restoring && path.endsWith('options.ini')) f.change();
  });
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false, recoveryNeeded: true });
  expect(f.events.filter(e => e === 'write:/games/a/patch.dll')).toEqual([]);
  expect(f.files.get('/games/a/patch.dll')?.toString()).toBe('new patch');
  expect(readJournal(f.journal)[0].recovery).toBeDefined();
});
it('cleans a failed private temporary write without restoring an untouched target', async () => {
  const f = fixture();
  f.onMutation(path => { if (path.endsWith('.tmp')) throw new Error('temporary write failed'); });
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false });
  expect(f.events.filter(e => e === 'write:/games/a/patch.dll')).toEqual([]);
  expect([...f.files.keys()].filter(p => p.endsWith('.tmp'))).toEqual([]);
  expect(readJournal(f.journal)).toEqual([]);
});
it('preserves the first undo point through successful managed reapplication', async () => {
  const f = fixture();
  expect(await f.service.apply(f.request)).toMatchObject({ ok: true });
  expect(await f.service.apply(f.request)).toMatchObject({ ok: true });
  const record = readJournal(f.journal)[0];
  expect(record.recovery).toBeUndefined();
  expect(record.backups).toEqual([{ path: '/games/a/patch.dll', base64: Buffer.from('original patch').toString('base64') }]);
  expect(await revertRecipe('fix', f.deps)).toMatchObject({ ok: true });
  expect(f.files.get('/games/a/patch.dll')?.toString()).toBe('original patch');
});
it('refuses an automatic apply when the replan after downloading leaves a step to a person', async () => {
  const f = fixture();
  f.files.set('/games/a/settings.json', Buffer.from('{"vsync":"1"}'));
  f.recipe.steps.unshift({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'settings.json', configKey: 'vsync', configValue: '0', configFormat: 'json' });
  const fetch = f.deps.fetch;
  // The game rewrites its config into something the engine cannot edit while the download runs.
  f.deps.fetch = async url => { f.files.set('/games/a/settings.json', Buffer.from('{ broken')); return fetch(url); };
  const authority = { journalKey: f.deps.gameKey, beforeWrite: async () => {}, assertCurrent: () => {} };
  expect(await applyRecipe(f.recipe, { installDir: '/games/a' }, { ...f.deps, authority, automatic: true })).toMatchObject({ ok: false });
  expect(f.events).toEqual([]);
  expect(readJournal(f.journal)).toEqual([]);
});
it('refuses mutation if an existing target cannot be backed up', async () => {
  const f = fixture(); f.deps.readFileBytes = () => null;
  expect(await f.service.apply(f.request)).toMatchObject({ ok: false });
  expect(f.events).toEqual([]);
});
