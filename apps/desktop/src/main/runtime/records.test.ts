// @vitest-environment node
import { expect, it } from 'vitest';
import { configurationDigest, manifestDigest } from './manifest';
import { dependencyIdentity, installationSelectionSchema, runtimeInstanceSchema } from './records';
import { NATIVE_RUNNER_RELEASE, UMU_RUNNER_RELEASE } from './registry';

it('validates strict local installation selections with no artifact authority', () => {
  const selection = { schemaVersion: 1, installationId: '1c90a2ae-08b0-4d9c-99dc-26426fda2150', generation: 1,
    releaseId: UMU_RUNNER_RELEASE.releaseId, manifestDigest: manifestDigest(UMU_RUNNER_RELEASE), instanceId: 'a'.repeat(64),
    configurationRevision: 1, configurationDigest: configurationDigest(UMU_RUNNER_RELEASE), layout: 'managed' };
  expect(installationSelectionSchema.parse(selection)).toEqual(selection);
  for (const patch of [{ generation: 0 }, { generation: 1.5 }, { schemaVersion: 2 }, { installationId: 'bad' }, { manifestDigest: 'bad' }, { downloadUrl: 'https://evil.test/a' }]) {
    expect(installationSelectionSchema.safeParse({ ...selection, ...patch }).success).toBe(false);
  }
});
it('binds instance identity to known dependency metadata, leaving unknown unresolved', () => {
  const first = dependencyIdentity(UMU_RUNNER_RELEASE, [{ id: 'steam-runtime', status: 'known', metadata: { buildId: '1', version: 'sniper' } }]);
  const second = dependencyIdentity(UMU_RUNNER_RELEASE, [{ id: 'steam-runtime', status: 'known', metadata: { buildId: '2', version: 'sniper' } }]);
  expect(first.status).toBe('resolved');
  expect(first.instanceId).not.toBe(second.instanceId);
  expect(dependencyIdentity(UMU_RUNNER_RELEASE, [{ id: 'steam-runtime', status: 'known', metadata: { version: 'sniper', buildId: '1' } }])).toEqual(first);
  expect(dependencyIdentity(UMU_RUNNER_RELEASE, [{ id: 'steam-runtime', status: 'unknown' }])).toEqual({ status: 'unresolved', unresolvedDependencyIds: ['steam-runtime'] });
  expect(dependencyIdentity(UMU_RUNNER_RELEASE, [])).toEqual({ status: 'unresolved', unresolvedDependencyIds: ['steam-runtime'] });
  expect(dependencyIdentity(NATIVE_RUNNER_RELEASE, []).status).toBe('resolved');
  expect(() => dependencyIdentity(UMU_RUNNER_RELEASE, [{ id: 'other', status: 'unknown' }])).toThrow();
});
it('records local component paths, states, verification and dependency observations strictly', () => {
  const instance = { schemaVersion: 1, instanceId: 'a'.repeat(64), releaseId: UMU_RUNNER_RELEASE.releaseId,
    manifestDigest: manifestDigest(UMU_RUNNER_RELEASE), state: 'ready', componentPaths: { launcher: '/state/umu-run', proton: '/state/proton' },
    verificationLevel: 'entrypoints', verifiedAt: '2026-09-20T12:00:00.000Z', dependencyObservations: [{ id: 'steam-runtime', status: 'unknown' }] };
  expect(runtimeInstanceSchema.parse(instance)).toEqual(instance);
  expect(runtimeInstanceSchema.safeParse({ ...instance, verifiedAt: undefined }).success).toBe(false);
  expect(runtimeInstanceSchema.safeParse({ ...instance, verifiedAt: 'yesterday' }).success).toBe(false);
  expect(runtimeInstanceSchema.safeParse({ ...instance, state: 'pending', verificationLevel: 'none', verifiedAt: undefined }).success).toBe(true);
  expect(runtimeInstanceSchema.safeParse({ ...instance, sourceUrl: 'https://evil.test/a' }).success).toBe(false);
  expect(runtimeInstanceSchema.safeParse({ ...instance, componentPaths: { launcher: '../umu-run' } }).success).toBe(false);
});
