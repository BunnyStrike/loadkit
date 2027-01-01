// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import initSqlJs from 'sql.js';
import { catalogV2Schema, type CatalogV2 } from '@rig/catalog/catalog-format-v2';
import { signingProblems, type RecipeCheckReport } from '@rig/catalog/recipe-check-report';
import { buildSqliteV2 } from '@rig/catalog/sqlite-format-v2';
import { linkState } from './links';
import { passed, renderReport } from './report';
import { checkCatalog, type CheckDeps } from './run';
import { clamScanner, type Run } from './scanner';

const NOW = new Date('2026-12-31T12:00:00Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** A real zip, so the engine's own reader opens it. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, n, data); central.push(entry, n); offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

type Fields = Record<string, unknown>;
const PATCH = zip({ 'patch.dll': 'library', 'art/one.txt': 'one' });
const pin = { id: id(9), revision: 1 };
const file = (bytes: Buffer, over: Fields = {}) => ({ kind: 'origin', artifact: pin, originUrl: 'https://files.example.com/patch.zip', sha256: sha(bytes), byteLength: bytes.length, name: 'Patch 1.0', mutates: [], undo: 'Delete patch.dll and art/.', ...over });
const archive = { kind: 'archive', artifact: pin, artifactDest: '' };
const config = (over: Fields = {}) => ({ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'settings.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini', ...over });
function catalog(...recipes: Fields[]): CatalogV2 {
  return catalogV2Schema.parse({ schemaVersion: 2, games: [{ id: id(1), name: 'Test Game', slug: 'test-game', summary: '', recipes: recipes.map((over, i) => ({
    id: id(100 + i), title: 'Patch the game', slug: `patch-${i}`, category: 'patch', riskClass: 'standard', problem: '', intro: '', prerequisites: '', caveats: 'Does not fix sound.',
    steps: [archive], downloads: [file(PATCH)], appliesTo: ['steam-machine'], provenance: [{ url: 'https://wiki.example.com/patch', supports: 'The patch.' }],
    verifiedOn: [{ deviceClass: 'steam-machine', date: '2026-12-01', observed: 'Reached the menu.' }], qualification: null, automaticApply: false, ...over })) }] });
}
const deps = (over: CheckDeps = {}): CheckDeps => ({ now: NOW, links: async (urls) => new Map([...urls].map((u) => [u, 'ok'])), download: async () => PATCH, scanner: async () => async () => new Map(), ...over });
const json = (c: unknown) => Buffer.from(JSON.stringify(c));
async function check(recipe: Fields, over: CheckDeps = {}): Promise<RecipeCheckReport['recipes'][number]['checks']> {
  return (await checkCatalog(json(catalog(recipe)), deps(over))).recipes[0].checks;
}

describe('a good recipe', () => {
  it('passes checks 1 to 5, leaves check 6 waiting and may be signed, from JSON and from a release candidate', async () => {
    const good = catalog({ steps: [archive, config()] });
    for (const bytes of [json(good), buildSqliteV2(await initSqlJs(), good, 7)]) {
      const report = await checkCatalog(bytes, deps());
      expect(passed(report), renderReport(report)).toBe(true);
      expect(report.recipes[0].deviceRun).toBe('waiting');
      expect(signingProblems(report, good, sha(bytes))).toEqual([]);
    }
  });
  it('covers settings in the Windows prefix, JSON settings, downloads and recipes with only manual steps', async () => {
    for (const recipe of [
      { steps: [config({ configPathRoot: 'prefix-userprofile', configFile: 'AppData/Local/Game/settings.json', configFormat: 'json' })], downloads: [] },
      { steps: [config({ configFile: 'settings.json', configFormat: 'json', configKey: 'video.vsync' })], downloads: [] },
      { steps: [{ kind: 'artifact', artifact: pin, artifactDest: '<downloads>/patch.zip' }] },
      { steps: [{ kind: 'manual', manualText: 'Turn VSync off.' }], downloads: [] },
    ]) expect((await check(recipe))['apply-revert']).toMatchObject({ status: 'pass', problems: [] });
  });
});

describe('1 schema', () => {
  it.each([
    [{ games: [] }, /does not declare a format version/],
    [{ schemaVersion: 3, games: [] }, /format version 3 is not supported/],
    [{ schemaVersion: 2, games: [], extra: true }, /unrecognized key/i],
  ])('refuses %j', async (input, message) => {
    const report = await checkCatalog(json(input), deps());
    expect(report.catalogProblems.join()).toMatch(message);
    expect(passed(report)).toBe(false);
  });
});

describe('2 lint', () => {
  it.each<[string, Fields, RegExp]>([
    ['placeholder text', { intro: 'TODO write this' }, /intro still has placeholder text/],
    ['hidden characters', { intro: 'safe\u202Eexe' }, /hidden or control characters/],
    ['no caveats', { caveats: ' ' }, /caveats are empty/],
    ['repeated step', { steps: [archive, config(), config()] }, /step 3 repeats step 2/],
    ['conflicting steps', { steps: [archive, config(), config({ configValue: '1' })] }, /steps 2 and 3 set VSync in settings.ini to different values/],
    ['future check', { verifiedOn: [{ deviceClass: 'steam-machine', date: '2027-02-01', observed: 'x' }] }, /dated in the future/],
  ])('catches %s', async (_name, recipe, message) => {
    const { lint } = await check(recipe);
    expect(lint.status).toBe('fail');
    expect(lint.problems.join()).toMatch(message);
  });
  it('fails on a link that is gone, and only notes one that could not be confirmed', async () => {
    expect((await check({}, { links: async (urls) => new Map([...urls].map((u) => [u, 'gone'])) })).lint.problems.join()).toMatch(/wiki.example.com\/patch no longer exists/);
    const unsure = (await check({}, { links: async (urls) => new Map([...urls].map((u) => [u, 'unconfirmed'])) })).lint;
    expect(unsure).toMatchObject({ status: 'pass', warnings: [expect.stringMatching(/could not be confirmed/)] });
  });
  it('reads 404 as gone, and a refusal or no answer as unconfirmed', async () => {
    const answer = (status: number) => linkState('https://a.example.com/', async () => new Response(null, { status }));
    expect(await Promise.all([answer(200), answer(404), answer(403)])).toEqual(['ok', 'gone', 'unconfirmed']);
    expect(await linkState('https://a.example.com/', async () => { throw new Error('offline'); })).toBe('unconfirmed');
  });
});

describe('3 permissions', () => {
  it.each<[string, Fields, RegExp]>([
    ['an unnamed program in an archive', { downloads: [file(PATCH, { undo: 'Delete the files.' })] }, /adds the program patch.dll without naming it/],
    ['a download that does not say what it changes', { downloads: [file(PATCH, { mutates: undefined })] }, /does not say which game files it changes/],
    ['a program run with no way back', { steps: [{ kind: 'prefix-exec', prefixExecArtifact: pin, prefixExecArgs: null, prefixExecWorkingDir: null }], downloads: [file(PATCH, { undo: null })] }, /does not say how to undo it/],
    ['a replaced game program', { steps: [{ kind: 'artifact', artifact: pin, artifactDest: 'Game.exe' }], qualification: { version: 1, profiles: [{ store: 'steam', appId: '1', os: 'linux', arch: 'x64', launcher: 'steam', runner: 'native', executable: 'game.exe', sha256: 'a'.repeat(64), checkedOn: '2026-12-01', evidence: 'https://wiki.example.com/patch', observed: 'x' }] } }, /replaces the game's program Game.exe/],
    ['a replaced game program behind a backslash', { steps: [{ kind: 'artifact', artifact: pin, artifactDest: 'bin\\Game.exe' }], qualification: { version: 1, profiles: [{ store: 'steam', appId: '1', os: 'linux', arch: 'x64', launcher: 'steam', runner: 'native', executable: 'bin/Game.exe', sha256: 'a'.repeat(64), checkedOn: '2026-12-01', evidence: 'https://wiki.example.com/patch', observed: 'x' }] } }, /replaces the game's program bin\/Game.exe/],
  ])('catches %s', async (_name, recipe, message) => {
    const { permissions } = await check(recipe);
    expect(permissions.status).toBe('fail');
    expect(permissions.problems.join()).toMatch(message);
  });
});

describe('3 permissions, program names', () => {
  it.each(['d.dll', 'd.dll.', 'driver.sys', 'shortcut.lnk'])('catches %s when only a longer name is mentioned', async (name) => {
    const bytes = zip({ [name]: 'x' });
    const { permissions } = await check({ downloads: [file(bytes, { undo: 'Delete patched.dll., olddriver.sys and my-shortcut.lnk.' })] }, { download: async () => bytes });
    expect(permissions.problems.join()).toContain(`adds the program ${name} without naming it`);
  });
});

describe('4 files', () => {
  it('fails on malware, a failed download or no scanner, and then never unpacks the file', async () => {
    for (const [over, message] of [
      [{ scanner: async () => async (paths) => new Map([[paths[0], 'Win.Test.EICAR']]) }, /found Win.Test.EICAR/],
      [{ download: async () => { throw new Error('The download did not match the signed catalog'); } }, /did not match/],
      [{ scanner: async () => { throw new Error('no malware scanner found'); } }, /no malware scanner/],
    ] satisfies [CheckDeps, RegExp][]) {
      const checks = await check({}, over);
      expect(checks.files.problems.join()).toMatch(message);
      expect([checks.permissions.status, checks['apply-revert'].status]).toEqual(['not-run', 'not-run']);
    }
  });
  it('trusts ClamAV only with recent signatures and a clear answer', async () => {
    const clam = (version: string, code = 0, stdout = ''): Run => async (_c, args) => (args[0] === '--version' ? { code: 0, stdout: version } : { code, stdout });
    const at = { now: NOW, exists: (p: string) => ['/var/lib/clamav/main.cvd', '/var/lib/clamav/daily.cld'].includes(p) }, fresh = 'ClamAV 1.5.5/27400/Wed Dec 30 09:26:11 2026\n';
    await expect(clamScanner({ ...at, run: async () => { throw new Error('ENOENT'); } })).rejects.toThrow('no malware scanner found');
    await expect(clamScanner({ ...at, run: clam('ClamAV 1.5.5\n') })).rejects.toThrow('how old');
    await expect(clamScanner({ ...at, exists: (p) => p === '/var/lib/clamav/daily.cvd', run: clam(fresh) })).rejects.toThrow('no complete set');
    await expect(clamScanner({ ...at, run: clam('ClamAV 1.5.5/27400/Tue Dec 1 09:26:11 2026') })).rejects.toThrow('days old');
    const scan = async (code: number, stdout: string) => (await clamScanner({ ...at, run: clam(fresh, code, stdout) }))(['/f', '/g']);
    expect((await scan(0, '/f: OK\n/g: OK\n')).size).toBe(0);
    expect([...await scan(1, '/f: OK\n/g: Eicar-Signature FOUND\n')]).toEqual([['/g', 'Eicar-Signature']]);
    await expect(scan(2, '/f: OK\n/g: OK\n')).rejects.toThrow('did not finish');
    await expect(scan(0, '/f: OK\n')).rejects.toThrow('skipped a file');
    await expect(scan(1, '/f: OK\n/g: OK\n')).rejects.toThrow('unclear');
  });
  it('scans what the app unpacks, not only the zip', async () => {
    // The app ignores a zip's local headers and a scanner may not, so it can see an empty archive here.
    const odd = Buffer.from(PATCH);
    odd.writeUInt16LE(99, 8);
    const scanner = async () => async (paths: string[]) => new Map(paths.filter((p) => readFileSync(p, 'utf8') === 'library').map((p) => [p, 'Test.Marker']));
    const { files } = await check({ downloads: [file(odd)] }, { download: async () => odd, scanner });
    expect(files).toMatchObject({ status: 'fail', problems: [expect.stringMatching(/patch.dll: the malware scan found Test.Marker/)] });
  });
  it.each<[string, Buffer, RegExp]>([
    ['tries to leave the game folder', zip({ '../outside.txt': 'x' }), /escapes the extraction directory/],
    ['is not a zip', Buffer.from('this is not a zip file at all'), /not a zip archive/],
    ['has no files in it', zip({ 'art/': '' }), /has no files in it/],
  ])('fails an archive that %s', async (_name, bytes, message) => {
    expect((await check({ downloads: [file(bytes)] }, { download: async () => bytes })).files.problems.join()).toMatch(message);
  });
});

describe('5 apply and revert', () => {
  it('accepts a setting in a folder the game already has, and notes a step the app would not do', async () => {
    const result = (await check({ steps: [archive, config({ configFile: 'Engine/Config/settings.ini' }), config({ configFile: 'settings.xml', configFormat: 'xml' })] }))['apply-revert'];
    expect(result).toMatchObject({ status: 'pass', problems: [], warnings: [expect.stringMatching(/^step 3 was not tried/)] });
  });
  it('catches a folder the undo leaves behind', async () => {
    // Today's engine cleans up folders made by archives, not ones made for a single file.
    expect((await check({ steps: [{ kind: 'artifact', artifact: pin, artifactDest: 'mods/patch.pak' }] }))['apply-revert'].problems.join()).toMatch(/revert left game\/mods\/ behind/);
  });
  it('catches a native program that comes back without permission to run', async () => {
    const script = zip({ 'start.sh': 'echo' });
    expect((await check({ downloads: [file(script, { undo: 'Restores start.sh.' })] }, { download: async () => script }))['apply-revert'].problems.join()).toMatch(/did not restore game\/start.sh \(its permissions changed\)/);
  });
});

describe('the command', () => {
  it('never exits 0 without checking, also when started through a link or without .ts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loadkit-check-command-'));
    try {
      const bad = join(dir, 'bad.json'), link = join(dir, 'link');
      writeFileSync(bad, '{"games":[]}');
      symlinkSync(import.meta.dirname, link);
      for (const main of [join(link, 'main.ts'), join(link, 'main')]) {
        const { status, stdout } = spawnSync(process.execPath, ['--import', 'tsx', main, bad], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
        expect([status, stdout]).toEqual([1, expect.stringContaining('Not ready to sign.')]);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});
