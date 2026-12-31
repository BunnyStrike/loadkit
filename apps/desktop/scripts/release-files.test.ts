// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { parseFeed, recordLinux, verifyMacRehearsal, verifyRelease } from './release-files.mjs';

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
  it('checks a rehearsal on its own, and never takes one for a release or the other way round', () => {
    expect(() => verifyMacRehearsal(dir)).toThrow(/not a rehearsal/);
    macRecord({ signed: false });
    for (const n of [APPIMAGE, 'latest-linux.yml', 'linux-build-record.json']) rmSync(join(dir, n));
    expect(verifyMacRehearsal(dir)).toEqual({ version: V, gitSha: SHA });
    expect(() => verifyMacRehearsal(dir, { commit: 'b'.repeat(40) })).toThrow(/built from a{40}, not b{40}/);
    put('latest-mac.yml', feed(MAC.slice(1)));
    expect(() => verifyMacRehearsal(dir)).toThrow(/latest-mac\.yml lists/);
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
  it('refuses a feed whose hash is wrong for a file of the right size', () => {
    const right = hash('sha512', 'base64', APPIMAGE);
    put('latest-linux.yml', feed([APPIMAGE]).replaceAll(right, hash('sha512', 'base64', 'other')));
    expect(() => verifyRelease(dir)).toThrow(/is not the file latest-linux\.yml describes/);
  });
  it('refuses a feed whose top-level path or hash is not in its list', () => {
    const [head, tail] = feed(MAC).split('path: ');
    put('latest-mac.yml', `${head}path: other.zip\n${tail!.split('\n').slice(1).join('\n')}`);
    expect(() => verifyRelease(dir)).toThrow(/path and sha512 do not match/);
    put('latest-mac.yml', `${head}path: ${MAC[0]}\nsha512: wrong\n`);
    expect(() => verifyRelease(dir)).toThrow(/path and sha512 do not match/);
  });
  it('refuses a Mac file its record does not name', () => {
    macRecord({ files: { ...Object.fromEntries(MAC.map(n => [n, hash('sha256', 'hex', n)])), [MAC[3]!]: hash('sha256', 'hex', 'other') } });
    expect(() => verifyRelease(dir)).toThrow(/arm64\.dmg is not the file mac-build-record\.json names/);
  });
  it('refuses Linux and Mac builds of different versions', () => {
    const other = MAC.map(n => n.replace(V, '1.2.4'));
    for (const n of MAC) rmSync(join(dir, n));
    for (const n of other) put(n, n);
    put('latest-mac.yml', feed(other, '1.2.4'));
    macRecord({ version: '1.2.4', files: Object.fromEntries(other.map(n => [n, hash('sha256', 'hex', n)])) });
    expect(() => verifyRelease(dir)).toThrow(/Linux is version 1\.2\.3 and Mac is 1\.2\.4/);
  });
  it('refuses records without a full commit', () => {
    expect(() => recordLinux(dir, { version: V, gitSha: 'abc123' })).toThrow(/could not read the commit/);
    macRecord({ gitSha: 'abc123' });
    expect(() => verifyRelease(dir)).toThrow(/mac-build-record\.json has no valid commit/);
  });
  it('refuses release files left over from another version, and ignores the rest of the folder', () => {
    put('builder-debug.yml', '');
    expect(verifyRelease(dir)).toEqual({ version: V, gitSha: SHA });
    put('Loadkit-1.2.2.AppImage', 'old');
    expect(() => verifyRelease(dir)).toThrow(/not part of 1\.2\.3: Loadkit-1\.2\.2\.AppImage/);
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

describe('the command', () => {
  const script = fileURLToPath(new URL('./release-files.mjs', import.meta.url));
  const run = (args: string[], { file = script, sha }: { file?: string; sha?: string } = {}) => {
    const env = { ...process.env };
    delete env.GITHUB_SHA;
    if (sha) env.GITHUB_SHA = sha;
    const r = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it('exits 0 for a good folder and says what it checked', () => {
    expect(run(['verify', dir])).toMatchObject({ code: 0, out: `Linux and Mac files OK: Loadkit ${V} from ${SHA}\n` });
    expect(run(['verify', dir, '--commit', SHA]).code).toBe(0);
  });
  it('exits 1 without the Mac files unless --linux-only is given', () => {
    rmSync(join(dir, 'mac-build-record.json'));
    expect(run(['verify', dir])).toMatchObject({ code: 1, err: expect.stringMatching(/mac-build-record\.json is missing/) });
    expect(run(['verify', dir, '--linux-only'])).toMatchObject({ code: 0, out: expect.stringMatching(/^Linux files OK/) });
  });
  it('exits 1 for another commit, a short commit and unknown options', () => {
    expect(run(['verify', dir, '--commit', 'b'.repeat(40)])).toMatchObject({ code: 1, err: expect.stringMatching(/built from a{40}, not b{40}/) });
    for (const args of [['verify', dir, '--commit', 'aaaaaaa'], ['verify', dir, '--force'], ['verify'], ['publish', dir]]) {
      expect(run(args).code, args.join(' ')).toBe(1);
    }
  });

  it('records only on GitHub, for the commit of the run, from a clean checkout', () => {
    const repo = join(dir, 'repo');
    const file = join(repo, 'apps/desktop/scripts/release-files.mjs');
    mkdirSync(join(repo, 'apps/desktop/scripts'), { recursive: true });
    copyFileSync(script, file);
    writeFileSync(join(repo, 'apps/desktop/package.json'), JSON.stringify({ version: V }));
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'x');
    const head = git('rev-parse', 'HEAD');
    expect(run(['record', dir], { file })).toMatchObject({ code: 1, err: expect.stringMatching(/only runs on GitHub/) });
    expect(run(['record', dir], { file, sha: 'b'.repeat(40) }).code).toBe(1);
    expect(run(['record', dir], { file, sha: head }).code).toBe(0);
    expect(run(['verify', dir, '--linux-only', '--commit', head], { file }).code).toBe(0);
    writeFileSync(join(repo, 'new.txt'), '');
    expect(run(['record', dir], { file, sha: head })).toMatchObject({ code: 1, err: expect.stringMatching(/checkout has changes/) });
  });
});
