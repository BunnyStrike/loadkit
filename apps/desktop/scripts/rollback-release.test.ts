// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APPIMAGE, MAC, SHA, V, deps, feed, hash, puts, setUp, tearDown, world } from './fixtures/release-world';
import { promote } from './promote-release';
import { publish } from './publish-release';
import { rollback, type RollbackOptions } from './rollback-release';

const GOOD = '1.2.2';
const files = (v: string) => [`Loadkit-${v}.AppImage`, ...['x64.zip', 'arm64.zip', 'x64.dmg', 'arm64.dmg'].map(end => `Loadkit-${v}-${end}`)];
const good = (os: string) => feed(os === 'linux' ? files(GOOD).slice(0, 1) : files(GOOD).slice(1), GOOD);
const at = (name: string) => world.bucket.get(`releases/${name}`);
const go = (o: Partial<RollbackOptions> = {}, d = deps()) => rollback({ version: V, ...o }, d);
const toStable = async (...shares: number[]) => { for (const share of shares) await promote({ version: V, share }, deps()); world.calls = []; };
const SITE = ['Loadkit-x86_64.AppImage', 'Loadkit-arm64.dmg', 'Loadkit-x64.dmg'].reduce((s, n) => `${s}fileName: "${n}",\nsha256: "${'0'.repeat(64)}",\n`, `export const LOADKIT_VERSION = "${V}";\n`);

beforeEach(async () => {
  setUp();
  for (const f of files(GOOD)) world.bucket.set(`releases/${f}`, f);
  for (const os of ['linux', 'mac']) for (const c of ['latest', 'beta']) world.bucket.set(`releases/${c}-${os}.yml`, good(os));
  await publish({ folder: world.dir, commit: SHA }, deps());
  world.calls = [];
});
afterEach(tearDown);

describe('rollback', () => {
  it('takes a build everyone had back in both channels and on the website, without the gate', async () => {
    await toStable(10, 100);
    expect(at('Loadkit-x86_64.AppImage')).toBe(APPIMAGE);
    await go({}, deps({ env: { ...deps().env, LOADKIT_DEVICE_SUITE_TOKEN: undefined } }));
    for (const os of ['linux', 'mac']) for (const c of ['latest', 'beta']) expect(at(`${c}-${os}.yml`)).toBe(`${good(os)}withdrawn: ${V}\n`);
    expect(at('Loadkit-x86_64.AppImage')).toBe(`Loadkit-${GOOD}.AppImage`);
    expect(at('Loadkit-arm64.dmg')).toBe(`Loadkit-${GOOD}-arm64.dmg`);
    expect(at('Loadkit-x64.dmg.sha256')).toContain(hash('sha256', 'hex', `Loadkit-${GOOD}-x64.dmg`));
    expect(world.calls.some(c => c.startsWith('gate'))).toBe(false);
    expect(at(APPIMAGE)).toBe(APPIMAGE); // the files stay
  });
  it('leaves the website alone when the bad build was only out for a share', async () => {
    await toStable(10);
    await go();
    expect(at('latest-linux.yml')).toBe(`${good('linux')}withdrawn: ${V}\n`);
    expect(at('Loadkit-x86_64.AppImage')).toBeUndefined();
  });
  it('takes back a build that only reached beta, and keeps the share of the one in stable', async () => {
    world.bucket.set('releases/latest-linux.yml', `${good('linux')}stagingPercentage: 10\n`);
    await go();
    await go(); // and again: a build for a share must not reach the website
    expect(at('beta-linux.yml')).toBe(`${good('linux')}withdrawn: ${V}\n`);
    expect(at('latest-linux.yml')).toBe(`${good('linux')}stagingPercentage: 10\nwithdrawn: ${V}\n`);
    expect(at('Loadkit-x86_64.AppImage')).toBeUndefined();
  });
  it('leaves a newer beta alone', async () => {
    await toStable(10, 100);
    world.bucket.set('releases/beta-linux.yml', feed(['x'], '1.2.4'));
    await go();
    expect(at('beta-linux.yml')).toBe(feed(['x'], '1.2.4'));
    expect(at('latest-linux.yml')).toContain(`version: ${GOOD}`);
  });
  it('never lets the version out again', async () => {
    await toStable(10);
    await go();
    await expect(promote({ version: V, share: 10 }, deps())).rejects.toThrow(/was rolled back/);
    await expect(publish({ folder: world.dir, commit: SHA, force: true }, deps())).rejects.toThrow(/was rolled back/);
  });
  it('keeps naming the withdrawn version while the next one is out for a share, and can go back again', async () => {
    await toStable(10, 100);
    await go();
    const next = (n: string) => n.replaceAll(V, '1.2.4');
    for (const f of [APPIMAGE, ...MAC]) world.bucket.set(`releases/${next(f)}`, next(f));
    world.bucket.set('releases/feeds/1.2.4-linux.yml', feed([next(APPIMAGE)], '1.2.4'));
    await promote({ version: '1.2.4', share: 10, platform: 'linux' }, deps());
    expect(at('latest-linux.yml')).toBe(`${feed([next(APPIMAGE)], '1.2.4')}stagingPercentage: 10\nwithdrawn: ${V}\n`);
    expect(at('good-linux.txt')).toBe(`${GOOD}\n`);
    await go({ version: '1.2.4' });
    expect(at('latest-linux.yml')).toBe(`${good('linux')}withdrawn: ${V} 1.2.4\n`);
  });
  // 1.2.4, as Linux alone: in beta, and in stable for these shares.
  const release4 = async (...shares: number[]) => {
    const f = 'Loadkit-1.2.4.AppImage';
    world.bucket.set(`releases/${f}`, f);
    world.sent.set(`releases/${f}`, { Metadata: { sha256: hash('sha256', 'hex', f) } });
    for (const key of ['feeds/1.2.4-linux.yml', 'beta-linux.yml']) world.bucket.set(`releases/${key}`, feed([f], '1.2.4'));
    for (const share of shares) await promote({ version: '1.2.4', share, platform: 'linux' }, deps());
  };
  it('never goes back to a paused build: bad only in beta, while stable is paused', async () => {
    await toStable(10, 100, 0);
    await release4();
    await go({ version: '1.2.4' });
    expect(at('beta-linux.yml')).toBe(`${good('linux')}withdrawn: 1.2.4\n`);
    expect(at('latest-linux.yml')).toBe(`${feed([APPIMAGE])}stagingPercentage: 0\nwithdrawn: 1.2.4\n`);
    expect(at('Loadkit-x86_64.AppImage')).toBe(APPIMAGE); // never had 1.2.4
  });
  it('never goes back to a build that was paused after an earlier rollback', async () => {
    await toStable(10, 100);
    await go();
    await promote({ version: GOOD, share: 0 }, deps());
    await release4(10);
    await expect(go({ version: '1.2.4', platform: 'linux' })).rejects.toThrow(/no good build is kept/);
    await expect(promote({ version: '1.2.4', share: 20, platform: 'linux' }, deps())).rejects.toThrow(/was rolled back/);
    expect(at('latest-linux.yml')).toContain('version: 1.2.4');
  });
  it('withdraws a version no channel offers any more, and the website stops offering it', async () => {
    await toStable(10, 100);
    await release4(10);
    await go();
    expect(at('latest-linux.yml')).toBe(`${feed(['Loadkit-1.2.4.AppImage'], '1.2.4')}stagingPercentage: 10\nwithdrawn: ${V}\n`);
    expect(at('Loadkit-x86_64.AppImage')).toBe(`Loadkit-${GOOD}.AppImage`);
    await go({ version: '1.2.4' });
    for (const c of ['latest', 'beta']) expect(at(`${c}-linux.yml`)).toBe(`${good('linux')}withdrawn: ${V} 1.2.4\n`);
    await expect(promote({ version: V, share: 10 }, deps())).rejects.toThrow(/was rolled back/);
  });
  it('can go back two builds, and after a promote that broke off', async () => {
    await toStable(10, 100);
    await release4(10, 100);
    await go({ version: '1.2.4' });
    expect(at('latest-linux.yml')).toContain(`version: ${V}`);
    world.failPut = 'releases/latest-linux.yml';
    world.bucket.set('releases/feeds/1.2.5-linux.yml', feed(['Loadkit-1.2.4.AppImage'], '1.2.5').replace('1.2.4.', '1.2.5.'));
    await expect(promote({ version: '1.2.5', share: 10, platform: 'linux' }, deps())).rejects.toThrow();
    world.failPut = undefined;
    await go();
    expect(at('latest-linux.yml')).toBe(`${good('linux')}withdrawn: 1.2.4 ${V}\n`);
    expect(at('Loadkit-x86_64.AppImage')).toBe(`Loadkit-${GOOD}.AppImage`);
  });
  it('finishes the website also after the next version has started', async () => {
    await toStable(10, 100);
    world.failPut = 'releases/Loadkit-x86_64.AppImage.sha256';
    await expect(go()).rejects.toThrow('connection lost');
    world.failPut = undefined;
    await release4(10);
    await go();
    expect(at('Loadkit-x86_64.AppImage.sha256')).toContain(hash('sha256', 'hex', `Loadkit-${GOOD}.AppImage`));
    expect(at('latest-linux.yml')).toContain('version: 1.2.4');
  });
  it('goes back to the last build everyone had, not to one that was replaced halfway', async () => {
    await toStable(10);
    await release4(10);
    await go({ version: '1.2.4', platform: 'linux' });
    expect(at('latest-linux.yml')).toContain(`version: ${GOOD}`);
  });
  it.each(['latest-linux.yml', 'beta-linux.yml', `feeds/${V}-linux.withdrawn`, 'Loadkit-x86_64.AppImage.sha256'])('finishes after losing the connection at %s, and still takes the Mac back', async (name) => {
    await toStable(10, 100);
    world.failPut = `releases/${name}`;
    await expect(go()).rejects.toThrow(/not everything is rolled back\. linux: connection lost/);
    expect(at('latest-mac.yml')).toContain(`version: ${GOOD}`);
    world.failPut = undefined;
    await go();
    for (const c of ['latest', 'beta']) expect(at(`${c}-linux.yml`)).toBe(`${good('linux')}withdrawn: ${V}\n`);
    expect(at(`feeds/${V}-linux.withdrawn`)).toBeDefined();
    expect(at('Loadkit-x86_64.AppImage.sha256')).toContain(hash('sha256', 'hex', `Loadkit-${GOOD}.AppImage`));
  });
  it('refuses when there is nothing to go back to, or nothing to take back', async () => {
    await expect(go({ version: '9.9.9' })).rejects.toThrow(/nothing to roll back/);
    await expect(go({ version: GOOD, platform: 'linux' })).rejects.toThrow(/no good build is kept/);
    await toStable(10);
    world.bucket.delete(`releases/Loadkit-${GOOD}.AppImage`);
    world.calls = [];
    await expect(go({ platform: 'linux' })).rejects.toThrow(/answered 404/);
    expect(puts()).toEqual([`put releases/feeds/${V}-linux.withdrawn`]);
  });
  it('uploads nothing on a dry run, and writes the site file otherwise', async () => {
    await toStable(10, 100);
    const site = join(world.dir, 'site.ts');
    writeFileSync(site, SITE);
    await go({ site, dryRun: true });
    expect(puts()).toEqual([]);
    expect(readFileSync(site, 'utf8')).toBe(SITE);
    await go({ site });
    expect(readFileSync(site, 'utf8')).toContain(`LOADKIT_VERSION = "${GOOD}"`);
    expect(readFileSync(site, 'utf8')).toContain(hash('sha256', 'hex', `Loadkit-${GOOD}-arm64.dmg`));
    writeFileSync(site, SITE);
    await go({ site }); // the website is right already, the file isn't
    expect(readFileSync(site, 'utf8')).toContain(`LOADKIT_VERSION = "${GOOD}"`);
  });
  it('checks the site file before the first upload', async () => {
    await toStable(10, 100);
    const site = join(world.dir, 'site.ts');
    writeFileSync(site, 'something else');
    for (const dryRun of [true, false]) await expect(go({ site, dryRun })).rejects.toThrow(/no single place for the version/);
    expect(puts()).toEqual([]);
  });
  it('leaves the site file alone, also when no good build is left for it', async () => {
    const site = join(world.dir, 'site.ts');
    writeFileSync(site, SITE);
    for (const os of ['linux', 'mac']) { // another build for a share, and the list empty
      world.bucket.set(`releases/beta-${os}.yml`, feed(['x'], '1.2.5'));
      world.bucket.set(`releases/latest-${os}.yml`, `${feed(['x'], '1.2.5')}stagingPercentage: 10\n`);
    }
    await go({ site });
    expect(at('latest-mac.yml')).toContain(`withdrawn: ${V}`);
    expect(readFileSync(site, 'utf8')).toBe(SITE);
  });
  it('leaves the site file alone, without an error, when the website offers something else', async () => {
    const site = join(world.dir, 'site.ts');
    writeFileSync(site, SITE);
    await go({ site });
    expect(readFileSync(site, 'utf8')).toBe(SITE);
    expect(world.logs.join('\n')).toMatch(/site file is unchanged/);
  });
});
