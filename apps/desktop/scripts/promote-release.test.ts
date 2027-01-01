// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APPIMAGE, MAC, SHA, V, deps, feed, hash, puts, setUp, tearDown, world } from './fixtures/release-world';
import { promote, rewriteSite, type PromoteOptions } from './promote-release';
import { publish } from './publish-release';
import { withShare } from './release-bucket';

const SITE = `export const LOADKIT_VERSION = "1.2.2";
  fileName: "Loadkit-x86_64.AppImage",
  // a comment
  sha256: "${'0'.repeat(64)}",
  fileName: "Loadkit-arm64.dmg",
  sha256: "${'1'.repeat(64)}",
  fileName: "Loadkit-x64.dmg",
  sha256: "${'2'.repeat(64)}",
`;
const go = (share: number, o: Partial<PromoteOptions> = {}, d = deps()) => promote({ version: V, share, ...o }, d);
const stable = (os = 'linux') => world.bucket.get(`releases/latest-${os}.yml`);
const inBeta = async (linuxOnly = false) => { await publish({ folder: world.dir, commit: SHA, linuxOnly }, deps()); world.calls = []; };
beforeEach(setUp);
afterEach(tearDown);

describe('promote', () => {
  it('takes a beta build to a share, a bigger share, then everyone, and moves the website only at the end', async () => {
    await inBeta();
    await go(10);
    expect(stable()).toBe(`${feed([APPIMAGE])}stagingPercentage: 10\n`);
    expect(stable('mac')).toBe(`${feed(MAC)}stagingPercentage: 10\n`);
    await go(50);
    expect(stable()).toContain('stagingPercentage: 50');
    expect(puts()).toEqual([
      'feeds/1.2.2-linux.yml', 'good-linux.txt', 'feeds/1.2.2-mac.yml', 'good-mac.txt', 'latest-linux.yml', 'latest-mac.yml', 'latest-linux.yml', 'latest-mac.yml',
    ].map(n => `put releases/${n}`));
    expect(world.bucket.get('releases/feeds/1.2.2-linux.yml')).toBe(feed(['x'], '1.2.2'));
    expect(world.bucket.get('releases/good-linux.txt')).toBe('1.2.2\n');
    world.calls = [];
    await go(100);
    expect(stable()).toBe(feed([APPIMAGE]));
    expect(puts()).toEqual(['latest-linux.yml', 'latest-mac.yml',
      'Loadkit-x86_64.AppImage', 'Loadkit-x86_64.AppImage.sha256', 'Loadkit-arm64.dmg', 'Loadkit-arm64.dmg.sha256', 'Loadkit-x64.dmg', 'Loadkit-x64.dmg.sha256',
    ].map(n => `put releases/${n}`));
    expect(world.calls.indexOf('GET releases/latest-mac.yml')).toBeLessThan(world.calls.indexOf('put releases/Loadkit-x86_64.AppImage'));
    expect(world.bucket.get('releases/Loadkit-arm64.dmg')).toBe(`Loadkit-${V}-arm64.dmg`);
    expect(world.bucket.get('releases/Loadkit-x86_64.AppImage.sha256')).toBe(`${hash('sha256', 'hex', APPIMAGE)}  Loadkit-x86_64.AppImage\n`);
    const { ContentType, CacheControl } = world.sent.get('releases/Loadkit-arm64.dmg');
    expect([ContentType, CacheControl]).toEqual(['application/x-apple-diskimage', 'no-cache']);
    expect(world.logs.join('\n')).not.toMatch(/s3cret|t0ken/);
  });
  it('asks the gate again about this AppImage at every step, and stops on a no', async () => {
    await inBeta();
    await expect(go(10, {}, deps({}, { body: { allowed: false } }))).rejects.toThrow(/no passing run/);
    expect(puts()).toEqual([]);
    for (const share of [10, 100]) {
      world.calls = [];
      await go(share);
      expect(world.calls).toContain(`gate https://api.getloadkit.com ${hash('sha256', 'hex', APPIMAGE)}`);
    }
  });
  it('starts with a share, never with everyone', async () => {
    await inBeta();
    await expect(go(100)).rejects.toThrow(/Start with a share/);
    await expect(go(0)).rejects.toThrow(/nothing to pause/);
    for (const share of [-1, 101, 5.5]) await expect(go(share)).rejects.toThrow(/whole number/);
    expect(puts()).toEqual([]);
  });
  it('can pause at 0 and go on, but not take back a build everyone has', async () => {
    await inBeta();
    await go(10);
    await go(0);
    expect(stable()).toContain('stagingPercentage: 0');
    await expect(go(100)).rejects.toThrow(/is paused/);
    await go(20);
    await go(100);
    await expect(go(50)).rejects.toThrow(/can't take it back/);
    expect(stable()).toBe(feed([APPIMAGE]));
  });
  it('pauses at any share, whatever is wrong with the build, and only where it is out', async () => {
    await inBeta();
    await go(10, { platform: 'linux' });
    await go(100, { platform: 'linux' });
    const mac = stable('mac');
    world.bucket.delete(`releases/${APPIMAGE}`);
    world.bucket.delete(`releases/feeds/${V}-linux.yml`);
    await go(0, {}, deps({}, { body: { allowed: false } }));
    expect(stable()).toBe(`${feed([APPIMAGE])}stagingPercentage: 0\n`);
    expect(stable('mac')).toBe(mac);
  });
  it('pauses without the gate token, and says that the website still has a build everyone got', async () => {
    await inBeta();
    await go(10);
    const env = { ...deps().env, LOADKIT_DEVICE_SUITE_TOKEN: undefined };
    await go(0, {}, deps({ env }));
    expect(world.logs.join('\n')).not.toContain('The website still offers');
    await go(20);
    await go(100);
    await go(0);
    expect(world.logs.join('\n')).toContain(`The website still offers ${V}`);
  });
  it('pauses one system when the other fails, and a feed with a broken share', async () => {
    await inBeta();
    await go(10);
    world.failPut = 'releases/latest-linux.yml';
    await expect(go(0)).rejects.toThrow(/not everything is paused\. linux: connection lost/);
    expect(stable('mac')).toContain('stagingPercentage: 0');
    world.failPut = undefined;
    world.bucket.set('releases/latest-linux.yml', `${feed([APPIMAGE])}stagingPercentage: 12.5\n`);
    await expect(go(20)).rejects.toThrow(/no valid share/);
    await go(0);
    expect(stable()).toBe(`${feed([APPIMAGE])}stagingPercentage: 0\n`);
  });
  it('refuses a build whose Mac update files are gone', async () => {
    await inBeta();
    world.bucket.delete(`releases/${MAC[0]}`);
    await expect(go(10)).rejects.toThrow(/x64\.zip answered 404/);
    expect(puts()).toEqual([]);
  });
  it('refuses a build that never reached beta', async () => {
    await expect(go(10)).rejects.toThrow(/never reached beta/);
    world.failPut = 'releases/beta-linux.yml'; // files up, feed not
    await expect(publish({ folder: world.dir, commit: SHA }, deps())).rejects.toThrow('connection lost');
    world.calls = [];
    await expect(go(10)).rejects.toThrow(/never reached beta/);
    for (const os of ['linux', 'mac']) world.bucket.set(`releases/beta-${os}.yml`, feed(['x'], '1.2.4')); // abandoned, and beta moved on
    await expect(go(10)).rejects.toThrow(/never reached beta/);
    expect(puts()).toEqual([]);
  });
  it('still promotes a build after beta moved on, but not one older than stable', async () => {
    await inBeta();
    world.bucket.set('releases/beta-linux.yml', feed(['x'], '1.2.4'));
    await go(10);
    expect(stable()).toContain(`version: ${V}`);
    world.bucket.set('releases/latest-linux.yml', feed(['x'], '1.2.4'));
    await expect(go(20)).rejects.toThrow(/already offers 1\.2\.4/);
  });
  it('promotes Linux alone, and the Mac files when they follow', async () => {
    await inBeta(true);
    await expect(go(10)).rejects.toThrow(/never reached beta for mac.*--platform/);
    await go(10, { platform: 'linux' });
    await go(100, { platform: 'linux' });
    expect(stable('mac')).toContain('version: 1.2.2');
    await publish({ folder: world.dir, commit: SHA, force: true }, deps());
    await go(10, { platform: 'mac' });
    expect(stable()).toBe(feed([APPIMAGE]));
    await go(100);
    expect(stable('mac')).toBe(feed(MAC));
  });
  it('refuses a file that is no longer the one its feed describes', async () => {
    await inBeta();
    world.bucket.set(`releases/${APPIMAGE}`, 'other');
    await expect(go(10)).rejects.toThrow(/is not the file its feed describes/);
    world.bucket.set(`releases/${APPIMAGE}`, APPIMAGE);
    await go(10);
    world.calls = [];
    world.bucket.set(`releases/Loadkit-${V}-x64.dmg`, 'other');
    await expect(go(100)).rejects.toThrow(/x64\.dmg in the bucket is not/);
    expect(puts()).toEqual([]);
  });
  it('finishes when it is run again after losing the connection', async () => {
    await inBeta();
    await go(10);
    world.failPut = 'releases/Loadkit-arm64.dmg.sha256';
    await expect(go(100)).rejects.toThrow('connection lost');
    world.failPut = undefined;
    await go(100);
    expect(world.bucket.get('releases/Loadkit-x64.dmg')).toBe(`Loadkit-${V}-x64.dmg`);
  });
  it('keeps the website on the old release while the live feed is stale, and says when a download is', async () => {
    await inBeta();
    await go(10);
    world.calls = [];
    const stale = (end: string) => {
      const d = deps();
      const real = d.fetch;
      d.fetch = (async (url: string, init?: RequestInit) => String(url).endsWith(end) ? new Response('old') : real(url, init)) as typeof fetch;
      return d;
    };
    await expect(go(100, {}, stale('latest-linux.yml'))).rejects.toThrow(/not live yet/);
    expect(puts().join()).not.toContain('x86_64');
    await expect(go(100, {}, stale('.sha256'))).rejects.toThrow(/still served from an old copy/);
  });
  it('uploads nothing on a dry run', async () => {
    await inBeta();
    await go(10, { dryRun: true });
    expect(puts()).toEqual([]);
  });
  it('writes the site file at 100% only, and checks it before uploading', async () => {
    const site = join(world.dir, 'site.ts');
    writeFileSync(site, 'something else');
    await inBeta();
    await expect(go(10, { site })).rejects.toThrow(/--site needs/);
    await go(10);
    world.calls = [];
    await expect(go(100, { site })).rejects.toThrow(/no single place for the version/);
    expect(puts()).toEqual([]);
    writeFileSync(site, SITE);
    await go(100, { site, dryRun: true });
    expect(readFileSync(site, 'utf8')).toBe(SITE);
    await go(100, { site });
    const out = readFileSync(site, 'utf8');
    expect(out).toContain(`LOADKIT_VERSION = "${V}"`);
    expect(out).toContain(`  // a comment\n  sha256: "${hash('sha256', 'hex', APPIMAGE)}"`);
    for (const a of ['arm64', 'x64']) expect(out).toContain(`fileName: "Loadkit-${a}.dmg",\n  sha256: "${hash('sha256', 'hex', `Loadkit-${V}-${a}.dmg`)}"`);
  });
});

it('writes one share line, whatever the feed had', () => {
  expect(withShare('version: 1.0.0\nstagingPercentage: 5\npath: x\n', 20)).toBe('version: 1.0.0\npath: x\nstagingPercentage: 20\n');
  expect(withShare('version: 1.0.0\nstagingPercentage: 5', 100)).toBe('version: 1.0.0\n');
});
it('does not write a hash under another file name', () => {
  expect(() => rewriteSite(SITE.replace('fileName: "Loadkit-x64.dmg",', 'fileName: "Loadkit-x64.dmg", x: 1,'), V, { 'Loadkit-x64.dmg': 'f' })).toThrow(/Loadkit-x64\.dmg/);
});
