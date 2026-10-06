// @vitest-environment node
import { expect, it, vi } from 'vitest';
import type { RecipeEntry } from '../../shared/types';
import { createManagedAccess } from '../game-install/access';
import type { InstallJob } from '../game-install/journal';
import type { RunnerService } from '../runtime/service';
import { createQualifiedRecipeService } from './qualified-service';

function fixture(profile: 'proton' | 'independent', changed: 'drifted' | 'unresolved', phase: 'fingerprint' | 'alreadyApplied' | 'status') {
  let dependencyStatus: 'resolved' | 'drifted' | 'unresolved' = 'resolved';
  const job = { id: 'installation-a', state: 'ready', selection: {}, launch: { kind: 'umu' },
    identity: { loadkitUserId: 'owner', storeAccountId: '42', gameId: '123', installDir: '/games/a' } } as InstallJob;
  const inspectInstallation = vi.fn(async () => ({ integrity: 'intact', dependencyStatus,
    runnerVersion: dependencyStatus === 'resolved' ? '10.0-4' : undefined }));
  const runner = { planLaunch: async () => ({}), inspectInstallation,
    processes: { withMutation: async <T>(_id: string, operation: () => Promise<T>) => operation() } } as unknown as RunnerService;
  const access = createManagedAccess({
    auth: { getToken: () => 'token', getSession: async () => ({ userId: 'owner' }) },
    local: { getEpoch: () => 1, getLibrary: async () => ({ connection: { userId: '42', status: 'ready' }, games: [{ appId: '123' }] }) },
    readyJob: () => job, runner,
  });
  const recipe: RecipeEntry = { id: 'fix', title: 'Fix', category: 'patch', provenance: [], verifiedOn: [], riskClass: 'standard',
    appliesTo: ['generic-desktop'], qualification: { version: 1, profiles: [{ store: 'gog', appId: '123', os: 'linux', arch: 'x64',
      launcher: 'loadkit', runner: profile, ...(profile === 'proton' ? { runnerVersion: '10.0-4' } : {}), executable: 'game.exe',
      sha256: 'a'.repeat(64), checkedOn: '2026-09-13', evidence: 'https://example.com/test', observed: 'Tested' }] }, steps: [{ kind: 'archive' }] };
  const changeDuring = async (current: typeof phase) => { if (current === phase) dependencyStatus = changed; await Promise.resolve(); };
  const fingerprint = vi.fn(async () => { await changeDuring('fingerprint'); return 'a'.repeat(64); });
  const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
  const service = createQualifiedRecipeService({ ...access,
    installed: () => [{ store: 'gog', appId: '123', name: 'Game', installDir: '/games/a' }],
    games: async () => [{ id: 'game', name: 'Game', art: {}, gogId: '123', recipes: [recipe] }],
    environment: () => ({ os: 'linux', arch: 'x64', deviceClass: 'generic-desktop' }), fingerprint,
    alreadyApplied: async () => { await changeDuring('alreadyApplied'); return false; },
    plan: () => ({ planned: [], refused: [], manual: [] }),
    status: async () => { await changeDuring('status'); return { applied: true, canRevert: true, installState: 'installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }; },
    apply,
  });
  return { service, apply, fingerprint, inspectInstallation, request: { recipe, gameKey: 'gog:123', installDir: '/games/a' } };
}

for (const phase of ['fingerprint', 'alreadyApplied'] as const) {
  for (const changed of ['drifted', 'unresolved'] as const) {
    it(`refuses exact Proton Apply when observations become ${changed} during ${phase}`, async () => {
      const f = fixture('proton', changed, phase);
      expect(await f.service.apply(f.request)).toMatchObject({ ok: false, reason: expect.stringContaining('runner and version') });
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.inspectInstallation).toHaveBeenCalledTimes(2);
      expect(f.fingerprint).toHaveBeenCalledOnce();
    });
    it(`preserves independent Apply when observations become ${changed} during ${phase}`, async () => {
      const f = fixture('independent', changed, phase);
      expect(await f.service.apply(f.request)).toMatchObject({ ok: true });
      expect(f.apply).toHaveBeenCalledOnce();
      expect(f.fingerprint).toHaveBeenCalledOnce();
    });
  }
}

it('refuses a stale exact-runner plan after asynchronous fingerprinting', async () => {
  const f = fixture('proton', 'drifted', 'fingerprint');
  expect((await f.service.plan(f.request)).refused).toEqual([{ stepIndex: -1, reason: expect.stringContaining('runner and version') }]);
  expect(f.fingerprint).toHaveBeenCalledOnce();
});
for (const changed of ['drifted', 'unresolved'] as const) {
  it(`does not expose qualified recipe status after observations become ${changed} during status inspection`, async () => {
    const f = fixture('proton', changed, 'status');
    expect(await f.service.status(f.request)).toMatchObject({ installState: 'unknown', canRevert: false });
    expect(f.fingerprint).toHaveBeenCalledOnce();
  });
}
