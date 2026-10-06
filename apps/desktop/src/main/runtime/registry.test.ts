// @vitest-environment node
import { expect, it } from 'vitest';
import { manifestDigest } from './manifest';
import { builtInRunnerRegistry, NATIVE_RUNNER_RELEASE, RunnerRegistry, UMU_RUNNER_RELEASE } from './registry';
import { UMU_CONFIGURATION_HASH, UMU_LAUNCHER, UMU_PROTON, UMU_RUNTIME_PROFILE } from './umu';

it('keeps exact A selectable after the new-install default advances to B', () => {
  const a = UMU_RUNNER_RELEASE, b = { ...a, releaseId: 'loadkit:umu-next', version: '1.4.5' };
  const registry = new RunnerRegistry([a, b], [{ host: b.host, content: b.content, releaseId: b.releaseId, manifestDigest: manifestDigest(b) }]);
  expect(registry.defaultFor(a.host, a.content)?.releaseId).toBe('loadkit:umu-next');
  expect(registry.resolve(a.releaseId, manifestDigest(a))).toEqual(a);
  expect(registry.resolve(a.releaseId, '0'.repeat(64))).toBeUndefined();
  expect(registry.resolve('saved-receipt-only', manifestDigest(a))).toBeUndefined();
});
it('rejects rebinding an ID, unsupported hosts and invalid default identities', () => {
  const a = UMU_RUNNER_RELEASE;
  expect(() => new RunnerRegistry([a, { ...a, notes: ['changed'] }], [])).toThrow('release ID');
  expect(() => new RunnerRegistry([{ ...a, host: { os: 'linux', arch: 'arm64' } }], [])).toThrow();
  expect(() => new RunnerRegistry([a], [{ host: a.host, content: a.content, releaseId: a.releaseId, manifestDigest: '0'.repeat(64) }])).toThrow();
});
it('contains only the known native and umu routes and preserves legacy config identity', () => {
  expect(builtInRunnerRegistry.defaultFor({ os: 'macos', arch: 'arm64' })).toEqual(NATIVE_RUNNER_RELEASE);
  expect(builtInRunnerRegistry.defaultFor({ os: 'linux', arch: 'x64' })).toEqual(UMU_RUNNER_RELEASE);
  expect(builtInRunnerRegistry.defaultFor({ os: 'macos', arch: 'arm64' }, { os: 'windows', arch: 'x64' })).toBeUndefined();
  expect(builtInRunnerRegistry.defaultFor({ os: 'windows', arch: 'x64' })).toBeUndefined();
  expect(builtInRunnerRegistry.legacy(UMU_RUNTIME_PROFILE)).toMatchObject({ releaseId: UMU_RUNNER_RELEASE.releaseId, configurationDigest: UMU_CONFIGURATION_HASH });
  expect(builtInRunnerRegistry.legacy('native-arm64')).toMatchObject({ releaseId: NATIVE_RUNNER_RELEASE.releaseId });
  expect(builtInRunnerRegistry.legacy('native-arm64')?.configurationDigest).toBeUndefined();
  expect(builtInRunnerRegistry.legacy('unknown')).toBeUndefined();
  expect(UMU_RUNNER_RELEASE.components.map(c => c.download.sha256)).toEqual([UMU_LAUNCHER.archiveSha256, UMU_PROTON.archiveSha256]);
  expect(UMU_RUNNER_RELEASE.dependencies).toEqual([{ id: 'steam-runtime', policy: 'observed' }]);
});
it('protects registered identities from mutation', () => {
  const input = structuredClone(UMU_RUNNER_RELEASE);
  const registry = new RunnerRegistry([input], []);
  input.notes.push('mutated input');
  expect(registry.resolve(UMU_RUNNER_RELEASE.releaseId, manifestDigest(UMU_RUNNER_RELEASE))).toEqual(UMU_RUNNER_RELEASE);
  expect(() => registry.resolve(UMU_RUNNER_RELEASE.releaseId, manifestDigest(UMU_RUNNER_RELEASE))!.notes.push('mutated output')).toThrow();
});
