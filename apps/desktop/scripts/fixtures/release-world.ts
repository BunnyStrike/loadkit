// A release folder, a bucket in memory and the public address in front of it, for the publish and promote tests.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReleaseDeps } from '../release-bucket';

export const V = '1.2.3';
export const SHA = 'a'.repeat(40);
export const APPIMAGE = `Loadkit-${V}.AppImage`;
export const MAC = ['x64.zip', 'arm64.zip', 'x64.dmg', 'arm64.dmg'].map(end => `Loadkit-${V}-${end}`);
export const hash = (kind: string, as: 'hex' | 'base64', s: string) => createHash(kind).update(s).digest(as);
export const feed = (names: string[], version = V) => [
  `version: ${version}`, 'files:',
  ...names.flatMap(n => [`  - url: ${n}`, `    sha512: ${hash('sha512', 'base64', n)}`, `    size: ${n.length}`]),
  `path: ${names[0]}`, `sha512: ${hash('sha512', 'base64', names[0]!)}`, '',
].join('\n');
export const record = (names: string[], extra = {}) => JSON.stringify({ version: V, gitSha: SHA, files: Object.fromEntries(names.map(n => [n, hash('sha256', 'hex', n)])), ...extra });
export const NOTARIZED = 'x.dmg: accepted\nsource=Notarized Developer ID\n';

/** What the fake bucket holds and what was asked of it. */
export const world = { dir: '', calls: [] as string[], logs: [] as string[], bucket: new Map<string, string>(), sent: new Map<string, any>(), failPut: undefined as string | undefined };
export const puts = () => world.calls.filter(c => c.startsWith('put '));

export function deps(over: Partial<ReleaseDeps> = {}, gate: { status?: number; body?: unknown } = {}): ReleaseDeps {
  return {
    env: { S3_ENDPOINT: 'https://s3.example.test', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's3cret', LOADKIT_RELEASE_BUCKET: 'b', LOADKIT_DEVICE_SUITE_TOKEN: 't0ken' },
    platform: 'darwin',
    tool: () => ({ ok: true, out: NOTARIZED }),
    log: l => void world.logs.push(l),
    s3: {
      send: async (cmd: any) => {
        const { Key, Body } = cmd.input;
        if (cmd.constructor.name === 'PutObjectCommand') {
          if (Key === world.failPut) throw new Error('connection lost');
          world.calls.push(`put ${Key}`);
          world.sent.set(Key, cmd.input);
          world.bucket.set(Key, String(Body));
          return {};
        }
        if (!world.bucket.has(Key)) throw Object.assign(new Error('no'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
        return { Body: { transformToByteArray: async () => Buffer.from(world.bucket.get(Key)!) }, Metadata: world.sent.get(Key)?.Metadata };
      },
    },
    fetch: (async (url: string, init?: RequestInit) => {
      if (url.includes('/device-suite/gate')) {
        if (new Headers(init?.headers).get('authorization') !== 'Bearer t0ken' || init?.redirect !== 'error') return new Response('', { status: 401 });
        world.calls.push(`gate ${new URL(url).origin} ${new URL(url).searchParams.get('appimageSha256')}`);
        return new Response(JSON.stringify(gate.body ?? { allowed: true, runId: 'run-7' }), { status: gate.status ?? 200 });
      }
      const key = new URL(url).pathname.slice(1);
      world.calls.push(`${init?.method} ${key}`);
      return world.bucket.has(key) ? new Response(init?.method === 'HEAD' ? null : world.bucket.get(key)) : new Response('', { status: 404 });
    }) as typeof fetch,
    ...over,
  };
}
/** A folder with a whole release of V, and 1.2.2 out in both channels. */
export function setUp() {
  const dir = mkdtempSync(join(tmpdir(), 'publish-release-'));
  const old = feed(['x'], '1.2.2');
  Object.assign(world, {
    dir, calls: [], logs: [], sent: new Map(), failPut: undefined,
    bucket: new Map(['latest-linux', 'latest-mac', 'beta-linux', 'beta-mac'].map(n => [`releases/${n}.yml`, old])),
  });
  for (const n of [APPIMAGE, ...MAC]) writeFileSync(join(dir, n), n);
  writeFileSync(join(dir, 'latest-linux.yml'), feed([APPIMAGE]));
  writeFileSync(join(dir, 'latest-mac.yml'), feed(MAC));
  writeFileSync(join(dir, 'linux-build-record.json'), record([APPIMAGE]));
  writeFileSync(join(dir, 'mac-build-record.json'), record(MAC, { signed: true }));
}
export const tearDown = () => rmSync(world.dir, { recursive: true, force: true });
