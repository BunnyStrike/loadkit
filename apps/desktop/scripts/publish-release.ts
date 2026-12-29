/**
 * Publishes a release that verify accepts and the controller suite passed. Never builds, bumps or signs anything.
 *
 *   pnpm --filter @novalite/loadkit-desktop run release:publish <folder> --commit <sha> [--dry-run] [--linux-only] [--force] [--site <file>]
 *
 * --dry-run     every check, the read-only ones against the bucket included, and no upload
 * --linux-only  publish the AppImage alone; the Mac files can follow with a second run without it and with --force
 * --force       finish an upload that broke off, or add the Mac files. Only with the same files: never replaces a published one
 * --site        the download page's releases.ts, to write the new version and hashes into. Not with --linux-only
 *
 * Needs a Mac unless --linux-only is given: only Apple's tools can say whether Gatekeeper accepts the .dmg files.
 * Everything private comes from the environment, never from this repository: S3_ENDPOINT, S3_ACCESS_KEY_ID,
 * S3_SECRET_ACCESS_KEY, LOADKIT_RELEASE_BUCKET and LOADKIT_DEVICE_SUITE_TOKEN.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
// @ts-expect-error plain .mjs helper without types
import { parseFeed, verifyRelease } from './release-files.mjs';

const PREFIX = 'releases';
const DOWNLOADS = 'https://dl.getloadkit.com';
/** Pinned. The suite runner can be pointed at a local server with LOADKIT_API_BASE; a release must not be. */
const GATE = 'https://api.getloadkit.com/api/v1/device-suite/gate';
const MAC_ARCHES = ['arm64', 'x64'] as const;
const NEEDED = ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'LOADKIT_RELEASE_BUCKET', 'LOADKIT_DEVICE_SUITE_TOKEN'] as const;

interface S3Like { send(command: any): Promise<any> }
export interface PublishDeps {
  env: Record<string, string | undefined>;
  s3: S3Like;
  fetch: typeof fetch;
  platform: NodeJS.Platform;
  /** Runs one of Apple's checks; they write their verdict to stderr, so both streams come back. */
  tool: (cmd: string, args: string[]) => { ok: boolean; out: string };
  log: (line: string) => void;
}
export interface PublishOptions { folder: string; commit: string; dryRun?: boolean; linuxOnly?: boolean; force?: boolean; site?: string }

interface Upload { name: string; key: string; type: string }
interface Platform { feed: string; versioned: Upload[]; stable: Upload[] }

const BINARY = 'application/octet-stream';
const DMG = 'application/x-apple-diskimage';

/** Names under releases/. The stable ones never carry a version: the site links to them, and a Steam shortcut to the
 *  AppImage would break if an update renamed it. */
function plan(version: string, linuxOnly: boolean): Platform[] {
  const up = (name: string, type: string, as = name): Upload => ({ name, key: `${PREFIX}/${as}`, type });
  const appImage = `Loadkit-${version}.AppImage`;
  const linux = { feed: 'latest-linux.yml', versioned: [up(appImage, BINARY)], stable: [up(appImage, BINARY, 'Loadkit-x86_64.AppImage')] };
  if (linuxOnly) return [linux];
  return [linux, {
    feed: 'latest-mac.yml',
    versioned: MAC_ARCHES.flatMap((a) => [up(`Loadkit-${version}-${a}.zip`, 'application/zip'), up(`Loadkit-${version}-${a}.dmg`, DMG)]),
    stable: MAC_ARCHES.map((a) => up(`Loadkit-${version}-${a}.dmg`, DMG, `Loadkit-${a}.dmg`)),
  }];
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function isNewer(candidate: string, baseline: string): boolean {
  const [a, b] = [candidate, baseline].map((v) => v.split('.').map(Number)) as [number[], number[]];
  const i = [0, 1, 2].find((n) => a[n] !== b[n]);
  return i !== undefined && a[i]! > b[i]!;
}

/** Only a real "not there" may count as one. A refused key or a dropped connection must stop the release instead. */
async function orMissing<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (err) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e.name === 'NoSuchBucket') throw new Error('that bucket does not exist. Check LOADKIT_RELEASE_BUCKET');
    if (e.$metadata?.httpStatusCode === 404 || e.name === 'NotFound' || e.name === 'NoSuchKey') return null;
    throw err;
  }
}

/** Throws unless the controller suite passed exactly this AppImage, or was overridden on it. Anything unclear is a no. */
async function requireSuitePass(sha: string, token: string, doFetch: typeof fetch): Promise<string> {
  const no = (why: string) => new Error(`controller suite gate refused: ${why}`);
  let res: Response;
  try {
    res = await doFetch(`${GATE}?appimageSha256=${sha}`, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    throw no(`no answer (${err instanceof Error ? err.name : 'error'})`);
  }
  if (res.status !== 200) throw no(`the server answered ${res.status}`);
  const body = (await res.json().catch(() => null)) as { allowed?: unknown; runId?: unknown; overrideReason?: unknown } | null;
  if (body?.allowed !== true) throw no(`no passing run for this AppImage (sha256 ${sha}). Run the suite on it first`);
  if (typeof body.runId !== 'string' || body.runId === '') throw no('the server named no run');
  return `run ${body.runId}${typeof body.overrideReason === 'string' && body.overrideReason ? `, override: ${body.overrideReason}` : ''}`;
}

function requireNotarized(path: string, tool: PublishDeps['tool']): void {
  const stapled = tool('xcrun', ['stapler', 'validate', path]);
  if (!stapled.ok) throw new Error(`${path} carries no notarization ticket\n${stapled.out}`);
  const gate = tool('spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', path]);
  // "accepted" alone is not enough: a Mac with the checks turned off says it too.
  if (!gate.ok || !/: accepted$/m.test(gate.out) || !/^source=Notarized Developer ID$/m.test(gate.out)) {
    throw new Error(`Gatekeeper does not report ${path} as notarized\n${gate.out}`);
  }
}

/** Writes the version and hashes into the download page's releases.ts. Throws, changing nothing, if a spot is not there exactly once. */
export function rewriteSite(text: string, version: string, shas: Record<string, string>): string {
  const swap = (from: string, pattern: RegExp, to: string, what: string) => {
    if ((from.match(new RegExp(pattern, `${pattern.flags}g`)) ?? []).length !== 1) throw new Error(`the site file has no single place for ${what}`);
    return from.replace(pattern, (_, before: string, after: string) => `${before}${to}${after}`);
  };
  let out = swap(text, /(export const LOADKIT_VERSION = ")[^"]*(";)/, version, 'the version');
  for (const [name, sha] of Object.entries(shas)) {
    // The hash belongs to the nearest fileName above it, with nothing but comments and space between them.
    const file = name.replace(/[.]/g, '\\.');
    out = swap(out, new RegExp(`(fileName: "${file}",(?:\\s|//[^\\n]*\\n)*sha256: ")[a-f0-9]*(")`), sha, name);
  }
  return out;
}

/** The files a feed names, with their hashes: two feeds that agree on this offer the same build. */
const offered = (feed: string) => (parseFeed(feed).files as { url: string; sha512: string }[]).map((f) => `${f.url} ${f.sha512}`).sort().join('\n');

export async function publish(o: PublishOptions, d: PublishDeps): Promise<void> {
  const missing = NEEDED.filter((k) => !d.env[k]);
  if (missing.length > 0) throw new Error(`not set: ${missing.join(', ')}`);
  if (!o.linuxOnly && d.platform !== 'darwin') throw new Error('checking the Mac files needs a Mac. Use one, or --linux-only');
  // The page has one version for all its downloads, so it can only move when the Mac files do too.
  if (o.linuxOnly && o.site !== undefined) throw new Error('--site needs the Mac files too. Leave it out, or leave out --linux-only');
  const Bucket = d.env.LOADKIT_RELEASE_BUCKET!;

  // --- 1. Every check, before the first upload
  const { version } = verifyRelease(o.folder, { linuxOnly: o.linuxOnly, commit: o.commit }) as { version: string };
  const platforms = plan(version, o.linuxOnly ?? false);
  const appImage = platforms[0]!.versioned[0]!;
  // What was checked is what goes up: from here on nothing is read from the folder again, except by Apple's tools.
  const bytes = new Map<string, Buffer>();
  for (const p of platforms) for (const name of [p.feed, ...p.versioned.map((u) => u.name)]) bytes.set(name, readFileSync(join(o.folder, name)));
  for (const p of platforms) {
    for (const f of parseFeed(bytes.get(p.feed)!.toString('utf8')).files as { url: string; sha512: string }[]) {
      if (createHash('sha512').update(bytes.get(f.url)!).digest('base64') !== f.sha512) throw new Error(`${f.url} changed while it was being checked`);
    }
  }
  const shas = Object.fromEntries(platforms.flatMap((p) => p.stable.map((u) => [u.key.slice(PREFIX.length + 1), sha256(bytes.get(u.name)!)])));
  const site = o.site === undefined ? null : rewriteSite(readFileSync(o.site, 'utf8'), version, shas);
  if (!o.linuxOnly) for (const a of MAC_ARCHES) requireNotarized(join(o.folder, `Loadkit-${version}-${a}.dmg`), d.tool);
  d.log(`controller suite: ${await requireSuitePass(sha256(bytes.get(appImage.name)!), d.env.LOADKIT_DEVICE_SUITE_TOKEN!, d.fetch)}`);
  const sums = new Map([...bytes].map(([name, b]) => [name, sha256(b)]));
  const alreadyUp = new Set<string>();
  for (const p of platforms) {
    // From the bucket, not the public address, which can answer with an older cached copy.
    const published = await orMissing(d.s3.send(new GetObjectCommand({ Bucket, Key: `${PREFIX}/${p.feed}` })));
    if (published) {
      const text = (await published.Body.transformToString()) as string;
      const advertised = parseFeed(text).version as string | undefined;
      if (!advertised || !/^\d+\.\d+\.\d+$/.test(advertised)) throw new Error(`the published ${p.feed} names no version`);
      // Installed copies only move up, so an equal or older version would reach nobody.
      if (isNewer(advertised, version) || (advertised === version && !o.force)) throw new Error(`${p.feed} already offers ${advertised}, and ${version} is not newer`);
      if (advertised === version && offered(text) !== offered(bytes.get(p.feed)!.toString('utf8'))) {
        throw new Error(`${p.feed} already offers a different build of ${version}. Copies that have it would never update, so release a new version`);
      }
    } else {
      // Nothing in the bucket but something at the public address means this is not the bucket behind it.
      const res = await d.fetch(`${DOWNLOADS}/${PREFIX}/${p.feed}`, { method: 'GET', cache: 'no-store' });
      if (res.status !== 404) throw new Error(`the bucket has no ${p.feed}, but ${DOWNLOADS} answers ${res.status} for it. Check LOADKIT_RELEASE_BUCKET`);
    }
    for (const u of p.versioned) {
      const there = await orMissing(d.s3.send(new HeadObjectCommand({ Bucket, Key: u.key })));
      if (!there) continue;
      if (!o.force) throw new Error(`${u.key} is already published. --force finishes a broken upload`);
      if (there.Metadata?.sha256 !== sums.get(u.name)) throw new Error(`${u.key} is already published and is not known to be this file. Release a new version`);
      alreadyUp.add(u.key);
    }
  }

  const put = async (Key: string, Body: Buffer | string, ContentType: string, fixedName = true) => {
    if (o.dryRun) return d.log(`would upload ${Key}`);
    // A name that is written again each release must not be served from an old cached copy.
    const extra = fixedName ? { CacheControl: 'no-cache' } : { Metadata: { sha256: sha256(Body as Buffer) } };
    await d.s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentType, ...extra }));
    d.log(`uploaded ${Key}`);
  };
  const live = async (key: string, method: 'GET' | 'HEAD') => {
    const res = await d.fetch(`${DOWNLOADS}/${key}`, { method, cache: 'no-store' });
    if (!res.ok) throw new Error(`${DOWNLOADS}/${key} answered ${res.status}`);
    return res;
  };

  // --- 2. In the order that fails safest: files, then the feed that names them, and the public download names only
  //        once the feeds are seen live. Until the feeds go up, nobody gets anything new. RELEASE.md says what a later stop means.
  for (const p of platforms) for (const u of p.versioned) if (!alreadyUp.has(u.key)) await put(u.key, bytes.get(u.name)!, u.type, false);
  if (!o.dryRun) for (const p of platforms) for (const u of p.versioned) await live(u.key, 'HEAD');
  for (const p of platforms) await put(`${PREFIX}/${p.feed}`, bytes.get(p.feed)!, 'text/yaml');
  if (!o.dryRun) {
    for (const p of platforms) {
      const text = await (await live(`${PREFIX}/${p.feed}`, 'GET')).text();
      if (offered(text) !== offered(bytes.get(p.feed)!.toString('utf8'))) {
        throw new Error(`the live ${p.feed} offers ${parseFeed(text).version}, not this build of ${version}. If that is an old cached copy, run this again with --force`);
      }
    }
  }
  for (const p of platforms) {
    for (const u of p.stable) {
      const name = u.key.slice(PREFIX.length + 1);
      await put(u.key, bytes.get(u.name)!, u.type);
      await put(`${u.key}.sha256`, `${shas[name]}  ${name}\n`, 'text/plain');
    }
  }
  if (!o.dryRun) {
    for (const [name, sha] of Object.entries(shas)) {
      const text = await (await live(`${PREFIX}/${name}.sha256`, 'GET')).text();
      if (!text.startsWith(sha)) throw new Error(`${version} is published, but ${name} is still served from an old copy. Clear the cache, or run this again later with --force`);
    }
  }
  if (site !== null && !o.dryRun) writeFileSync(o.site!, site);

  d.log(o.dryRun ? `\n${version} is ready. Nothing was uploaded.` : `\nPublished ${version}. The download page needs these:`);
  for (const [name, sha] of Object.entries(shas)) d.log(`${sha}  ${name}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      commit: { type: 'string' }, site: { type: 'string' },
      'dry-run': { type: 'boolean' }, 'linux-only': { type: 'boolean' }, force: { type: 'boolean' },
    },
  });
  if (positionals.length !== 1 || !/^[0-9a-f]{40}$/.test(values.commit ?? '')) {
    throw new Error('usage: release:publish <folder> --commit <40-character sha> [--dry-run] [--linux-only] [--force] [--site <file>]');
  }
  // pnpm runs this from the package folder; a relative path means the folder the command was typed in.
  const at = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);
  const env = process.env;
  await publish(
    { folder: at(positionals[0]!), commit: values.commit!, dryRun: values['dry-run'], linuxOnly: values['linux-only'], force: values.force, site: values.site && at(values.site) },
    {
      env,
      s3: new S3Client({ region: 'auto', endpoint: env.S3_ENDPOINT, credentials: { accessKeyId: env.S3_ACCESS_KEY_ID ?? '', secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '' } }),
      fetch,
      platform: process.platform,
      tool: (cmd, args) => {
        const r = spawnSync(cmd, args, { encoding: 'utf8' });
        return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
      },
      log: console.log,
    },
  );
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(`release:publish: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
