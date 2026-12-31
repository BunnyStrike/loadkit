// @vitest-environment node
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APPIMAGE, MAC, SHA, V, deps, feed, hash, puts, setUp, tearDown, world } from './fixtures/release-world';
import { publish, type PublishOptions } from './publish-release';
import { isNewer } from './release-bucket';

const go = (o: Partial<PublishOptions> = {}, d = deps()) => publish({ folder: world.dir, commit: SHA, ...o }, d);
beforeEach(setUp);
afterEach(tearDown);

describe('publish', () => {
  it('uploads files, then the beta feeds once the files are live, and leaves stable and the website alone', async () => {
    const stable = world.bucket.get('releases/latest-linux.yml');
    await go();
    expect(world.calls[0]).toBe(`gate https://api.getloadkit.com ${hash('sha256', 'hex', APPIMAGE)}`);
    expect(puts()).toEqual([
      APPIMAGE, `feeds/${V}-linux.yml`, `Loadkit-${V}-arm64.zip`, `Loadkit-${V}-arm64.dmg`, `Loadkit-${V}-x64.zip`, `Loadkit-${V}-x64.dmg`,
      `feeds/${V}-mac.yml`, 'beta-linux.yml', 'beta-mac.yml',
    ].map(n => `put releases/${n}`));
    expect(world.calls.indexOf(`HEAD releases/${APPIMAGE}`)).toBeLessThan(world.calls.indexOf('put releases/beta-linux.yml'));
    expect(world.bucket.get('releases/beta-linux.yml')).toBe(feed([APPIMAGE]));
    expect(world.bucket.get(`releases/feeds/${V}-mac.yml`)).toBe(feed(MAC));
    expect(world.bucket.get('releases/latest-linux.yml')).toBe(stable);
    expect(world.logs.join('\n')).not.toMatch(/s3cret|t0ken/);
  });
  it('uploads nothing on a dry run', async () => {
    await go({ dryRun: true });
    expect(puts()).toEqual([]);
    expect(world.calls.some(c => c.startsWith('gate'))).toBe(true);
  });
  it.each([
    ['no passing run', { body: { allowed: false } }, /no passing run/],
    ['a truthy but not true answer', { body: { allowed: 'yes', runId: 'r' } }, /no passing run/],
    ['no run id', { body: { allowed: true } }, /named no run/],
    ['a server error', { status: 500 }, /answered 500/],
  ])('refuses on %s, --force or not', async (_, gate, why) => {
    for (const force of [false, true]) await expect(go({ force }, deps({}, gate))).rejects.toThrow(why);
    expect(puts()).toEqual([]);
  });
  it('refuses when the gate cannot be reached', async () => {
    await expect(go({}, deps({ fetch: (async () => { throw new Error('t0ken'); }) as unknown as typeof fetch }))).rejects.toThrow(/refused: no answer \(Error\)$/);
    expect(puts()).toEqual([]);
  });
  it('refuses a release from another commit, or with a file changed', async () => {
    await expect(go({ commit: 'b'.repeat(40) })).rejects.toThrow(/built from/);
    writeFileSync(join(world.dir, APPIMAGE), 'other');
    await expect(go()).rejects.toThrow(/is not the file/);
    expect(world.calls).toEqual([]);
  });
  it('refuses a version that is up already, or not newer than the feed', async () => {
    world.bucket.set(`releases/${MAC[0]}`, 'old');
    await expect(go()).rejects.toThrow(/x64\.zip is already published/);
    world.bucket.set('releases/latest-linux.yml', feed([APPIMAGE]));
    await expect(go()).rejects.toThrow(/already offers 1\.2\.3/);
    expect(puts()).toEqual([]);
  });
  it('adds the Mac files to a Linux release with --force, without sending the AppImage again', async () => {
    await go({ linuxOnly: true });
    world.calls = [];
    await go({ force: true });
    expect(puts()).toContain(`put releases/${MAC[0]}`);
    expect(puts()).not.toContain(`put releases/${APPIMAGE}`);
    expect(world.bucket.get('releases/beta-mac.yml')).toBe(feed(MAC));
  });
  it.each([`Loadkit-${V}-x64.zip`, `feeds/${V}-mac.yml`, 'beta-mac.yml'])('finishes with --force after losing the connection at %s', async (name) => {
    world.failPut = `releases/${name}`;
    await expect(go()).rejects.toThrow('connection lost');
    world.failPut = undefined;
    await go({ force: true });
    expect([...world.sent.keys()]).toHaveLength(9);
  });
  it('never replaces a published build with another one of the same version, even with --force', async () => {
    world.bucket.set('releases/latest-linux.yml', feed(['x'], V));
    await expect(go({ force: true })).rejects.toThrow(/different build of 1\.2\.3/);
    world.bucket.set('releases/latest-linux.yml', feed(['x'], '1.2.2'));
    world.bucket.set(`releases/${APPIMAGE}`, 'another build'); // files up, feed not yet
    await expect(go({ force: true })).rejects.toThrow(/not known to be this file/);
    world.sent.set(`releases/${APPIMAGE}`, { Metadata: { sha256: 'f'.repeat(64) } });
    await expect(go({ force: true })).rejects.toThrow(/not known to be this file/);
    expect(puts()).toEqual([]);
  });
  it('notices the wrong world.bucket, on a dry run too', async () => {
    const missing = { send: async () => { throw Object.assign(new Error('x'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } }); } };
    await expect(go({ dryRun: true }, deps({ s3: missing }))).rejects.toThrow(/bucket does not exist/);
    const empty = { send: async () => { throw Object.assign(new Error('x'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } }); } };
    await expect(go({ dryRun: true }, deps({ s3: empty }))).rejects.toThrow(/bucket has no beta-linux\.yml, but/);
    world.bucket.clear(); // a real first release: nothing at the public address either
    await go({ dryRun: true });
  });
  it('refuses a published feed that names no version', async () => {
    world.bucket.set('releases/latest-linux.yml', 'nothing');
    await expect(go()).rejects.toThrow(/names no version/);
  });
  it('stops before the feeds when a file is not live', async () => {
    const d = deps();
    const real = d.fetch;
    d.fetch = (async (url: string, init?: RequestInit) => init?.method === 'HEAD' ? new Response(null, { status: 404 }) : real(url, init)) as typeof fetch;
    await expect(go({}, d)).rejects.toThrow(/answered 404/);
    expect(puts().join()).not.toContain('beta');
  });
  it('sends the right types, and keeps names that are written again out of caches', async () => {
    await go();
    const of = (n: string) => [world.sent.get(`releases/${n}`).ContentType, world.sent.get(`releases/${n}`).CacheControl];
    expect(of(APPIMAGE)).toEqual(['application/octet-stream', undefined]);
    expect(of(MAC[0]!)).toEqual(['application/zip', undefined]);
    expect(of(`feeds/${V}-mac.yml`)).toEqual(['text/yaml', undefined]);
    expect(of('beta-mac.yml')).toEqual(['text/yaml', 'no-cache']);
  });
  it.each(['beta', 'latest'])('refuses a build older than the %s feed, even with --force', async (name) => {
    world.bucket.set(`releases/${name}-linux.yml`, feed(['x'], '1.2.10'));
    await expect(go({ force: true })).rejects.toThrow(/already offers 1\.2\.10/);
    expect(puts()).toEqual([]);
  });
  it('stops when the world.bucket refuses the key instead of reading that as "not published"', async () => {
    const s3 = { send: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }); } };
    await expect(go({}, deps({ s3 }))).rejects.toThrow('denied');
    const d = deps();
    const real = d.s3.send;
    d.s3 = { send: async (cmd: any) => cmd.constructor.name === 'HeadObjectCommand' ? s3.send() : real(cmd) };
    await expect(go({}, d)).rejects.toThrow('denied');
  });
  it('refuses a dmg Gatekeeper does not call notarized, and Mac files off a Mac', async () => {
    await expect(go({}, deps({ tool: () => ({ ok: true, out: 'x.dmg: accepted\nsource=Developer ID\n' }) }))).rejects.toThrow(/as notarized/);
    await expect(go({}, deps({ tool: () => ({ ok: false, out: '' }) }))).rejects.toThrow(/no notarization ticket/);
    await expect(go({}, deps({ platform: 'linux' }))).rejects.toThrow(/needs a Mac/);
    await go({ linuxOnly: true }, deps({ platform: 'linux' }));
    expect(puts().join()).not.toMatch(/mac|dmg|zip/);
  });
  it('names every missing setting', async () => {
    await expect(go({}, deps({ env: { S3_ENDPOINT: 'x' } }))).rejects.toThrow('not set: S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, LOADKIT_RELEASE_BUCKET, LOADKIT_DEVICE_SUITE_TOKEN');
  });
});

it('compares versions by number', () => {
  expect(isNewer('0.10.0', '0.9.9')).toBe(true);
  expect(isNewer('1.2.3', '1.2.3')).toBe(false);
  expect(isNewer('1.2.9', '1.2.10')).toBe(false);
});
