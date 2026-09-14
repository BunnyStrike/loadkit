import { describe, expect, it } from 'vitest';
import { planGameInstall } from './game-install';

const request = {
  game: { store: 'gog', id: '123', buildId: 'build-1', os: 'windows', arch: 'x64' },
  host: { os: 'linux', arch: 'x64', osVersion: 'fixture-os', deviceClass: 'fixture-device' },
  ownership: 'current',
  backend: { qualified: true, available: true },
  runtime: { kind: 'proton', version: 'fixture-proton', configurationHash: 'a'.repeat(64), available: true, provisionable: false },
};

describe('game installation planning', () => {
  it('plans Windows content on Linux without claiming it has been tested', () => {
    expect(planGameInstall(request)).toMatchObject({ status: 'ready', compatibility: 'untested' });
  });
  it.each(['macos', 'windows', 'linux'])('accepts same-architecture native %s content', (os) => {
    expect(planGameInstall({ ...request, host: { os, arch: 'arm64' },
      game: { ...request.game, os, arch: 'arm64' }, runtime: { kind: 'native', available: true, provisionable: false },
    })).toMatchObject({ status: 'ready', compatibility: 'untested' });
  });
  it('allows 32-bit Windows content on x64 Windows natively', () => {
    expect(planGameInstall({ ...request, host: { os: 'windows', arch: 'x64' },
      game: { ...request.game, arch: 'x86' }, runtime: { kind: 'native', available: true, provisionable: false },
    })).toMatchObject({ status: 'ready' });
  });
  it.each(['macos', 'windows'])('rejects Proton on %s', (os) => {
    expect(planGameInstall({ ...request, host: { os, arch: 'x64' } }))
      .toMatchObject({ status: 'blocked', reason: 'runtime-platform' });
  });
  it('does not silently run Windows content as a native Mac game', () => {
    expect(planGameInstall({ ...request, host: { os: 'macos', arch: 'x64' },
      runtime: { kind: 'native', available: true, provisionable: false },
    })).toMatchObject({ status: 'blocked', reason: 'content-platform' });
  });
  it.each(['arm64', 'unknown'])('does not guess a Proton route for %s content', (arch) => {
    expect(planGameInstall({ ...request, game: { ...request.game, arch } }))
      .toMatchObject({ status: 'needs-information', reason: 'architecture-route' });
  });
  it('does not infer x64 Mac support on Apple Silicon', () => {
    expect(planGameInstall({ ...request, host: { os: 'macos', arch: 'arm64' },
      game: { ...request.game, os: 'macos' }, runtime: { kind: 'native', available: true, provisionable: false },
    })).toMatchObject({ status: 'needs-information', reason: 'architecture-route' });
  });
  it('requires qualification for Mac Wine', () => {
    expect(planGameInstall({ ...request, host: { os: 'macos', arch: 'arm64' },
      runtime: { ...request.runtime, kind: 'wine-macos' },
    })).toMatchObject({ status: 'blocked', reason: 'runtime-unqualified' });
  });
  it('does not infer ARM Linux Proton support', () => {
    expect(planGameInstall({ ...request, host: { os: 'linux', arch: 'arm64' } }))
      .toMatchObject({ status: 'needs-information', reason: 'architecture-route' });
  });
  it.each(['missing', 'stale'])('requires current ownership when %s', (ownership) => {
    expect(planGameInstall({ ...request, ownership }))
      .toMatchObject({ status: 'needs-information', reason: 'ownership-required' });
  });
  it('lists missing provisionable tools without saying the game is installed', () => {
    expect(planGameInstall({ ...request, backend: { qualified: true, available: false },
      runtime: { ...request.runtime, available: false, provisionable: true },
    })).toMatchObject({ status: 'setup-required', requirements: ['install-backend', 'install-runtime'] });
  });
  it('refuses an unavailable runtime we cannot provision', () => {
    expect(planGameInstall({ ...request, runtime: { ...request.runtime, available: false } }))
      .toMatchObject({ status: 'blocked', reason: 'runtime-unavailable' });
  });
  it('requires an exact compatibility runtime version', () => {
    expect(planGameInstall({ ...request, runtime: { ...request.runtime, version: undefined } }))
      .toMatchObject({ status: 'needs-information', reason: 'runtime-version' });
  });
  it('refuses an unqualified backend even if it is installed', () => {
    expect(planGameInstall({ ...request, backend: { qualified: false, available: true } }))
      .toMatchObject({ status: 'blocked', reason: 'backend-unqualified' });
  });
  const evidence = { status: 'tested', game: request.game, host: request.host,
    runtime: { kind: 'proton', version: 'fixture-proton', configurationHash: 'a'.repeat(64) },
    checkedAt: '2026-09-11T00:00:00Z', observed: 'Synthetic test fixture only.' };
  it('accepts evidence only for the precise selected setup', () => {
    expect(planGameInstall({ ...request, evidence })).toMatchObject({ compatibility: 'tested' });
  });
  it('does not carry a tested result across recipe or runtime configuration changes', () => {
    expect(planGameInstall({ ...request,
      runtime: { ...request.runtime, configurationHash: 'a'.repeat(64) },
      evidence: { ...evidence, runtime: { ...evidence.runtime, configurationHash: 'b'.repeat(64) } },
    })).toMatchObject({ status: 'ready', compatibility: 'needs-recheck' });
  });
  it.each([
    { game: { ...request.game, id: '456' } },
    { game: { ...request.game, buildId: 'build-2' } },
    { game: { ...request.game, arch: 'x86' } },
    { host: { ...request.host, os: 'macos' } },
    { host: { ...request.host, osVersion: 'new-os' } },
    { host: { ...request.host, deviceClass: 'different-device' } },
    { runtime: { kind: 'proton', version: 'other-proton', configurationHash: 'a'.repeat(64) } },
  ])('marks mismatched evidence as needing recheck: %j', (change) => {
    expect(planGameInstall({ ...request, evidence: { ...evidence, ...change } }))
      .toMatchObject({ status: 'ready', compatibility: 'needs-recheck' });
  });
  it('blocks a known failure only when the evidence matches', () => {
    expect(planGameInstall({ ...request, evidence: { ...evidence, status: 'blocked' } }))
      .toMatchObject({ status: 'blocked', reason: 'known-blocker' });
    expect(planGameInstall({ ...request, evidence: { ...evidence, status: 'blocked',
      game: { ...request.game, buildId: 'old-build' } } }))
      .toMatchObject({ status: 'ready', compatibility: 'needs-recheck' });
  });
  it.each([null, {}, { ...request, ownership: 'yes' }, { ...request, secret: 'must-not-echo' }])
  ('refuses malformed inputs without echoing their content', (input) => {
    const result = planGameInstall(input);
    expect(result).toMatchObject({ status: 'blocked', reason: 'invalid-request' });
    expect(JSON.stringify(result)).not.toContain('must-not-echo');
  });
});
