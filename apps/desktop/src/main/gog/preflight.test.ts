import { describe, expect, it } from 'vitest';
import { GOGDL_REVISION, gogInfoArgs, gogDownloadArgs, preflightGogInstall } from './preflight';

const request = {
  game: { store: 'gog', id: '123', buildId: 'build-1', os: 'windows', arch: 'x64' },
  host: { os: 'linux', arch: 'x64' }, ownership: 'current',
  backend: { revision: '4fe373914d625cbce75973e92f6c5c4faf9815e2', available: true },
  runtime: { kind: 'proton', version: 'fixture-proton', available: true, provisionable: false },
  libraryRoot: '/home/test/My Games', language: 'en-US',
};
const info = { buildId: 'build-1', folder_name: 'Fixture Game', dependencies: [] };

describe('GOG preflight contract', () => {
  it('pins the inspected backend revision', () => {
    expect(GOGDL_REVISION).toBe(request.backend.revision);
  });
  it('binds the exact returned build and appended directory into the plan', () => {
    expect(preflightGogInstall(request, info)).toMatchObject({ status: 'ready',
      compatibility: 'untested', target: { gameId: '123', buildId: 'build-1', contentPlatform: 'windows',
        installDir: '/home/test/My Games/Fixture Game', language: 'en-US', dependencyIds: [] } });
  });
  it('refuses the backend falling back to a default build', () => {
    expect(preflightGogInstall(request, { ...info, buildId: 'different' }))
      .toMatchObject({ status: 'blocked', reason: 'build-mismatch' });
  });
  it('marks dependency setup separately from downloadability', () => {
    expect(preflightGogInstall(request, { ...info, dependencies: ['DirectX'] }))
      .toMatchObject({ status: 'setup-required', requirements: ['install-dependencies'],
        target: { dependencyIds: ['DirectX'] } });
  });
  it.each(['../outside', '/absolute', 'C:\\escape', 'a/b', 'a\\b', '..', '.', 'NUL', 'con.txt', 'bad.', 'bad ', 'a\u0000b'])
  ('refuses an unsafe upstream folder %j', (folder_name) => {
    expect(preflightGogInstall(request, { ...info, folder_name }))
      .toMatchObject({ status: 'blocked', reason: 'invalid-metadata' });
  });
  it.each([null, {}, { ...info, dependencies: ['--execute'] }, { ...info, buildId: 123 }])
  ('refuses malformed metadata without echoing the raw response', (metadata) => {
    expect(preflightGogInstall(request, metadata)).toMatchObject({ status: 'blocked', reason: 'invalid-metadata' });
  });
  it('drops unrelated and credential-shaped fields from upstream output', () => {
    const result = preflightGogInstall(request, { ...info, access_token: 'SENTINEL_SECRET', nested: { raw: 'SENTINEL_SECRET' } });
    expect(result.status).toBe('ready');
    expect(JSON.stringify(result)).not.toContain('SENTINEL_SECRET');
  });
  it.each(['relative/path', '/', '/tmp/../'])('rejects a relative or filesystem-root library: %s', (libraryRoot) => {
    expect(preflightGogInstall({ ...request, libraryRoot }, info))
      .toMatchObject({ status: 'blocked', reason: 'invalid-request' });
  });
  it('resolves Windows paths with Windows semantics while tested on another host', () => {
    const windows = { ...request, host: { os: 'windows', arch: 'x64' }, libraryRoot: 'D:\\Games',
      runtime: { kind: 'native', available: true, provisionable: false } };
    expect(preflightGogInstall(windows, info)).toMatchObject({ status: 'ready',
      target: { installDir: 'D:\\Games\\Fixture Game' } });
    expect(preflightGogInstall({ ...windows, libraryRoot: 'D:Games' }, info).status).toBe('blocked');
  });
  it('does not turn an unqualified revision into a supported backend', () => {
    expect(preflightGogInstall({ ...request, backend: { ...request.backend, revision: 'latest' } }, info))
      .toMatchObject({ status: 'blocked', reason: 'backend-unqualified' });
  });
  it('builds an explicit info command without authentication secrets', () => {
    expect(gogInfoArgs(request, '/tmp/private auth.json')).toEqual([
      '--auth-config-path', '/tmp/private auth.json', 'info', '123',
      '--platform', 'windows', '--build', 'build-1', '--lang', 'en-US', '--skip-dlcs',
    ]);
  });
  it('passes the parent library directory once; gogdl appends the product folder', () => {
    expect(gogDownloadArgs(request, '/tmp/auth.json')).toEqual([
      '--auth-config-path', '/tmp/auth.json', 'download', '123',
      '--platform', 'windows', '--build', 'build-1', '--lang', 'en-US', '--skip-dlcs',
      '--path', '/home/test/My Games',
    ]);
  });
  it.each([['macos', 'osx'], ['linux', 'linux'], ['windows', 'windows']])
  ('maps content OS %s to gogdl %s independently of host OS', (os, expected) => {
    expect(gogInfoArgs({ ...request, game: { ...request.game, os } }, '/tmp/auth.json'))
      .toContain(expected);
  });
  it.each([
    { game: { ...request.game, id: '--help' } },
    { game: { ...request.game, buildId: '--help' } },
    { language: '--help' },
    { backend: { ...request.backend, revision: 'other' } },
  ])('refuses argument injection and unknown backend revisions: %j', (change) => {
    expect(() => gogInfoArgs({ ...request, ...change }, '/tmp/auth.json')).toThrow('Invalid GOG request');
  });
  it('requires an absolute credential-file path, never accepts a raw token option', () => {
    expect(() => gogInfoArgs(request, '--token=SECRET')).toThrow('Invalid GOG request');
  });
});
