// @vitest-environment node
// The real electron-updater against feeds as release:promote writes them. The other updater tests use a fake, which can't show
// that the library reads the file, the share and the withdrawn version the way we expect.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppImageUpdater } from 'electron-updater';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withShare } from '../../../scripts/promote-release';
import { initUpdater } from './index';

const feed = (version: string, extra = '') => `version: ${version}\nfiles:\n  - url: Loadkit-${version}.AppImage\n    sha512: x\n    size: 1\npath: Loadkit-${version}.AppImage\nsha512: x\n${extra}`;
let userDataPath: string;
beforeEach(() => { userDataPath = mkdtempSync(join(tmpdir(), 'updater-feed-')); });
afterEach(() => rmSync(userDataPath, { recursive: true, force: true }));

/** Runs one check. `place` is where this install falls between 0 and 100. Answers the version it would move to, or null. */
async function check(text: string, { current = '1.0.0', beta = false, place = 50 } = {}) {
  const last = Math.floor((place / 100) * 0xffffffff).toString(16).padStart(8, '0');
  writeFileSync(join(userDataPath, '.updaterId'), `00000000-0000-5000-8000-0000${last}`);
  const app = { version: current, name: 'Loadkit', isPackaged: true, userDataPath, baseCachePath: userDataPath, whenReady: async () => {}, onQuit() {}, quit() {}, relaunch() {} };
  const updater = new AppImageUpdater(null, app as any);
  const asked: string[] = [];
  (updater as any).httpExecutor = { request: async (o: { path: string }) => { asked.push(o.path.split('?')[0]!); return text; } };
  (updater as any)._testOnlyOptions = { platform: 'linux' };
  (updater as any).isUpdaterActive = () => true;
  let offered: string | null = null;
  updater.on('update-available', (i) => { offered = i.version; });
  const done = new Promise<void>((resolve, reject) => {
    for (const e of ['update-available', 'update-not-available'] as const) updater.on(e, () => resolve());
    updater.on('error', reject);
  });
  initUpdater({
    autoUpdater: updater, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: 'darwin', macSigned: false, // so it never downloads
    beta, currentVersion: current, readLastSeen: () => current, writeLastSeen() {}, emit() {}, log() {}, now: () => '',
  });
  await done;
  return { offered, asked };
}

describe('the update feed, read by the real electron-updater', () => {
  it('reads the stable or the beta file', async () => {
    const arch = process.arch === 'x64' ? '' : `-${process.arch}`;
    expect(await check(feed('1.0.1'))).toEqual({ offered: '1.0.1', asked: [`/releases/latest-linux${arch}.yml`] });
    expect(await check(feed('1.0.1'), { beta: true })).toEqual({ offered: '1.0.1', asked: [`/releases/beta-linux${arch}.yml`] });
  });
  it('gives a staged build to its share, and keeps them in as the share grows', async () => {
    const at = async (share: number, place: number) => (await check(withShare(feed('1.0.1'), share), { place })).offered;
    expect([await at(10, 5), await at(10, 50), await at(60, 5), await at(60, 50), await at(100, 99)]).toEqual(['1.0.1', null, '1.0.1', '1.0.1', '1.0.1']);
    expect(await at(0, 0)).toBeNull();
  });
  it.each([false, true])('never goes back just because the feed is older (beta: %s)', async (beta) => {
    expect((await check(feed('1.0.1'), { current: '1.0.2', beta })).offered).toBeNull();
  });
  it('goes back from a withdrawn version, but not from a newer one', async () => {
    const back = feed('1.0.1', 'rollbackFrom: 1.0.2\n');
    expect((await check(back, { current: '1.0.2' })).offered).toBe('1.0.1');
    expect((await check(back, { current: '1.0.3' })).offered).toBeNull();
    expect((await check(back, { current: '1.0.1' })).offered).toBeNull();
    expect((await check(back, { current: '1.0.0' })).offered).toBe('1.0.1');
  });
});
