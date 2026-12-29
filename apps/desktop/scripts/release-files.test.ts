// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { parseFeed, recordLinux, verifyRelease } from './release-files.mjs';

const V = '1.2.3';
const SHA = 'a'.repeat(40);
const APPIMAGE = `Loadkit-${V}.AppImage`;
const MAC = ['x64.zip', 'arm64.zip', 'x64.dmg', 'arm64.dmg'].map(end => `Loadkit-${V}-${end}`);
const hash = (kind: string, as: 'hex' | 'base64', s: string) => createHash(kind).update(s).digest(as);

let dir: string;
const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
const feed = (names: string[], version = V) => [
  `version: ${version}`, 'files:',
  ...names.flatMap(n => [`  - url: ${n}`, `    sha512: ${hash('sha512', 'base64', n)}`, `    size: ${n.length}`]),
  `path: ${names[0]}`, `sha512: ${hash('sha512', 'base64', names[0]!)}`, "releaseDate: '2026-01-01T00:00:00.000Z'", '',
].join('\n');
const macRecord = (over = {}) => put('mac-build-record.json', JSON.stringify({
  version: V, gitSha: SHA, signed: true, files: Object.fromEntries(MAC.map(n => [n, hash('sha256', 'hex', n)])), ...over,
}));

// Every file holds its own name, which is enough to give each a different hash.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'release-files-'));
  for (const n of [APPIMAGE, ...MAC]) put(n, n);
  put('latest-linux.yml', feed([APPIMAGE]));
  put('latest-mac.yml', feed(MAC));
  recordLinux(dir, { version: V, gitSha: SHA });
  macRecord();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('release-files', () => {
  it('records the AppImage and accepts a release built from one commit', () => {
    expect(JSON.parse(readFileSync(join(dir, 'linux-build-record.json'), 'utf8')))
      .toMatchObject({ version: V, gitSha: SHA, files: { [APPIMAGE]: hash('sha256', 'hex', APPIMAGE) } });
    expect(verifyRelease(dir)).toEqual({ version: V, gitSha: SHA });
  });
  it('refuses Linux and Mac builds from different commits', () => {
    macRecord({ gitSha: 'b'.repeat(40) });
    expect(() => verifyRelease(dir)).toThrow(/Linux was built from a{40} and Mac from b{40}/);
  });
  it('refuses an unsigned Mac build', () => {
    macRecord({ signed: false });
    expect(() => verifyRelease(dir)).toThrow(/not signed/);
  });
  it('refuses a file that changed after it was recorded', () => {
    put(APPIMAGE, 'other');
    expect(() => verifyRelease(dir)).toThrow(/is not the file linux-build-record\.json names/);
  });
  it('refuses a feed that describes another file or version', () => {
    put('latest-mac.yml', feed(MAC).replace(/size: \d+/, 'size: 1'));
    expect(() => verifyRelease(dir)).toThrow(/is not the file latest-mac\.yml describes/);
    put('latest-mac.yml', feed(MAC, '1.2.2'));
    expect(() => verifyRelease(dir)).toThrow(/latest-mac\.yml is for version 1\.2\.2/);
    put('latest-mac.yml', feed(MAC.slice(1)));
    expect(() => verifyRelease(dir)).toThrow(/latest-mac\.yml lists/);
  });
  it('needs the Mac files unless asked for Linux only', () => {
    rmSync(join(dir, 'mac-build-record.json'));
    expect(() => verifyRelease(dir)).toThrow(/mac-build-record\.json is missing/);
    expect(verifyRelease(dir, { linuxOnly: true })).toEqual({ version: V, gitSha: SHA });
  });
  it('does not record a build whose feed is for another version', () => {
    expect(() => recordLinux(dir, { version: '9.9.9', gitSha: SHA })).toThrow(/not 9\.9\.9/);
  });
  it('reads quoted values and extra keys in a feed', () => {
    expect(parseFeed("version: '1.0.0'\nfiles:\n  - url: a\n    size: 2\n    blockMapSize: 3\npath: a\n"))
      .toEqual({ version: '1.0.0', path: 'a', files: [{ url: 'a', size: '2', blockMapSize: '3' }] });
  });
});
