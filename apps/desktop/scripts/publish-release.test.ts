// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isNewer, publish, rewriteSite, type PublishDeps, type PublishOptions } from './publish-release';

const V = '1.2.3';
const SHA = 'a'.repeat(40);
const APPIMAGE = `Loadkit-${V}.AppImage`;
const MAC = ['x64.zip', 'arm64.zip', 'x64.dmg', 'arm64.dmg'].map(end => `Loadkit-${V}-${end}`);
const hash = (kind: string, as: 'hex' | 'base64', s: string) => createHash(kind).update(s).digest(as);
const feed = (names: string[], version = V) => [
  `version: ${version}`, 'files:',
  ...names.flatMap(n => [`  - url: ${n}`, `    sha512: ${hash('sha512', 'base64', n)}`, `    size: ${n.length}`]),
  `path: ${names[0]}`, `sha512: ${hash('sha512', 'base64', names[0]!)}`, '',
].join('\n');
const record = (names: string[], extra = {}) => JSON.stringify({ version: V, gitSha: SHA, files: Object.fromEntries(names.map(n => [n, hash('sha256', 'hex', n)])), ...extra });
const SITE = `export const LOADKIT_VERSION = "1.2.2";
  fileName: "Loadkit-x86_64.AppImage",
  // a comment
  sha256: "${'0'.repeat(64)}",
  fileName: "Loadkit-arm64.dmg",
  sha256: "${'1'.repeat(64)}",
  fileName: "Loadkit-x64.dmg",
  sha256: "${'2'.repeat(64)}",
`;
const NOTARIZED = 'x.dmg: accepted\nsource=Notarized Developer ID\n';

let dir: string;
let calls: string[];
let logs: string[];
let bucket: Map<string, string>;

function deps(over: Partial<PublishDeps> = {}, gate: { status?: number; body?: unknown } = {}): PublishDeps {
  return {
    env: { S3_ENDPOINT: 'https://s3.example.test', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's3cret', LOADKIT_RELEASE_BUCKET: 'b', LOADKIT_DEVICE_SUITE_TOKEN: 't0ken' },
    platform: 'darwin',
    tool: () => ({ ok: true, out: NOTARIZED }),
    log: l => void logs.push(l),
    s3: {
      send: async (cmd: any) => {
        const { Key, Body } = cmd.input;
        if (cmd.constructor.name === 'PutObjectCommand') {
          calls.push(`put ${Key}`);
          bucket.set(Key, String(Body));
          return {};
        }
        if (!bucket.has(Key)) throw Object.assign(new Error('no'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
        return { Body: { transformToString: async () => bucket.get(Key) } };
      },
    },
    fetch: (async (url: string, init?: RequestInit) => {
      if (url.includes('/device-suite/gate')) {
        calls.push(`gate ${new URL(url).origin} ${new URL(url).searchParams.get('appimageSha256')}`);
        return new Response(JSON.stringify(gate.body ?? { allowed: true, runId: 'run-7' }), { status: gate.status ?? 200 });
      }
      const key = new URL(url).pathname.slice(1);
      calls.push(`${init?.method} ${key}`);
      return bucket.has(key) ? new Response(init?.method === 'HEAD' ? null : bucket.get(key)) : new Response('', { status: 404 });
    }) as typeof fetch,
    ...over,
  };
}
const go = (o: Partial<PublishOptions> = {}, d = deps()) => publish({ folder: dir, commit: SHA, ...o }, d);
const puts = () => calls.filter(c => c.startsWith('put '));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'publish-release-'));
  calls = [];
  logs = [];
  bucket = new Map([['releases/latest-linux.yml', feed(['x'], '1.2.2')], ['releases/latest-mac.yml', feed(['x'], '1.2.2')]]);
  for (const n of [APPIMAGE, ...MAC]) writeFileSync(join(dir, n), n);
  writeFileSync(join(dir, 'latest-linux.yml'), feed([APPIMAGE]));
  writeFileSync(join(dir, 'latest-mac.yml'), feed(MAC));
  writeFileSync(join(dir, 'linux-build-record.json'), record([APPIMAGE]));
  writeFileSync(join(dir, 'mac-build-record.json'), record(MAC, { signed: true }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('publish', () => {
  it('uploads files, then feeds, and the public downloads only after the feeds are live', async () => {
    await go();
    expect(calls[0]).toBe(`gate https://api.getloadkit.com ${hash('sha256', 'hex', APPIMAGE)}`);
    expect(puts()).toEqual([
      ...[APPIMAGE, `Loadkit-${V}-arm64.zip`, `Loadkit-${V}-arm64.dmg`, `Loadkit-${V}-x64.zip`, `Loadkit-${V}-x64.dmg`,
        'latest-linux.yml', 'latest-mac.yml',
        'Loadkit-x86_64.AppImage', 'Loadkit-x86_64.AppImage.sha256', 'Loadkit-arm64.dmg', 'Loadkit-arm64.dmg.sha256', 'Loadkit-x64.dmg', 'Loadkit-x64.dmg.sha256',
      ].map(n => `put releases/${n}`),
    ]);
    expect(calls.indexOf('GET releases/latest-mac.yml')).toBeLessThan(calls.indexOf('put releases/Loadkit-x86_64.AppImage'));
    expect(calls.indexOf(`HEAD releases/${APPIMAGE}`)).toBeLessThan(calls.indexOf('put releases/latest-linux.yml'));
    expect(bucket.get('releases/Loadkit-arm64.dmg')).toBe(`Loadkit-${V}-arm64.dmg`);
    expect(bucket.get('releases/Loadkit-x86_64.AppImage.sha256')).toBe(`${hash('sha256', 'hex', APPIMAGE)}  Loadkit-x86_64.AppImage\n`);
    expect(logs.join('\n')).not.toMatch(/s3cret|t0ken/);
  });
  it('uploads nothing on a dry run, and leaves the site file alone', async () => {
    const site = join(dir, 'site.ts');
    writeFileSync(site, SITE);
    await go({ dryRun: true, site });
    expect(puts()).toEqual([]);
    expect(readFileSync(site, 'utf8')).toBe(SITE);
    expect(calls.some(c => c.startsWith('gate'))).toBe(true);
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
    writeFileSync(join(dir, APPIMAGE), 'other');
    await expect(go()).rejects.toThrow(/is not the file/);
    expect(calls).toEqual([]);
  });
  it('refuses a version that is up already, or not newer than the feed', async () => {
    bucket.set(`releases/${MAC[0]}`, 'old');
    await expect(go()).rejects.toThrow(/x64\.zip is already published/);
    bucket.set('releases/latest-linux.yml', feed(['x'], V));
    await expect(go()).rejects.toThrow(/already offers 1\.2\.3/);
    expect(puts()).toEqual([]);
    await go({ force: true });
    expect(puts()).toHaveLength(13);
  });
  it('never moves the feed back, even with --force', async () => {
    bucket.set('releases/latest-linux.yml', feed(['x'], '1.2.10'));
    await expect(go({ force: true })).rejects.toThrow(/already offers 1\.2\.10/);
    expect(puts()).toEqual([]);
  });
  it('stops when the bucket refuses the key instead of reading that as "not published"', async () => {
    const s3 = { send: async () => { throw Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }); } };
    await expect(go({}, deps({ s3 }))).rejects.toThrow('denied');
  });
  it('keeps the public downloads on the old release while the live feed is stale', async () => {
    const d = deps();
    const real = d.fetch;
    d.fetch = (async (url: string, init?: RequestInit) => String(url).endsWith('latest-linux.yml') ? new Response(feed(['x'], '1.2.2')) : real(url, init)) as typeof fetch;
    await expect(go({}, d)).rejects.toThrow(/offers 1\.2\.2, not 1\.2\.3/);
    expect(puts()).not.toContain('put releases/Loadkit-x86_64.AppImage');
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
  it('writes the version and hashes into the site file, and checks it before uploading', async () => {
    const site = join(dir, 'site.ts');
    writeFileSync(site, 'something else');
    await expect(go({ site })).rejects.toThrow(/no single place for the version/);
    expect(puts()).toEqual([]);
    writeFileSync(site, SITE);
    await go({ site });
    const out = readFileSync(site, 'utf8');
    expect(out).toContain(`LOADKIT_VERSION = "${V}"`);
    expect(out).toContain(`  // a comment\n  sha256: "${hash('sha256', 'hex', APPIMAGE)}"`);
    for (const a of ['arm64', 'x64']) expect(out).toContain(`fileName: "Loadkit-${a}.dmg",\n  sha256: "${hash('sha256', 'hex', `Loadkit-${V}-${a}.dmg`)}"`);
  });
});

it('compares versions by number', () => {
  expect(isNewer('0.10.0', '0.9.9')).toBe(true);
  expect(isNewer('1.2.3', '1.2.3')).toBe(false);
  expect(isNewer('1.2.9', '1.2.10')).toBe(false);
});
it('does not write a hash under another file name', () => {
  expect(() => rewriteSite(SITE.replace('fileName: "Loadkit-x64.dmg",', 'fileName: "Loadkit-x64.dmg", x: 1,'), V, { 'Loadkit-x64.dmg': 'f' })).toThrow(/Loadkit-x64\.dmg/);
});
