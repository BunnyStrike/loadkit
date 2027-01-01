/**
 * What release:publish (to beta), release:promote (to stable) and release:rollback share: the names in the bucket, the
 * checks on what is already published, and the controller suite gate.
 *
 * In the bucket, under releases/:
 *   Loadkit-<version>...        the files, uploaded once and never replaced
 *   feeds/<version>-<os>.yml    that version's update feed as it was built, never replaced. Written last, once the build is live in
 *                               beta, so it also proves that the build got there. Promoting copies it
 *   feeds/<version>-<os>.withdrawn
 *                               there once that version was rolled back, so it can't be published or promoted again
 *   beta-<os>.yml               the beta channel: always the newest build
 *   latest-<os>.yml             the stable channel. `stagingPercentage` in it is the share of installs that get the build.
 *                               Versions without channels read this one too, and follow the share as well
 *                               `withdrawn` lists the versions an install has to leave, whatever its share, also for an older one
 *   good-<os>.txt               the versions stable had for everyone before the one it offers now. Rollback goes to the newest.
 *                               Pausing or rolling back a version takes it out
 *   Loadkit-x86_64.AppImage...  the website's downloads: the last build that is stable for everyone
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
// @ts-expect-error plain .mjs helper without types
import { parseFeed } from './release-files.mjs';

export const PREFIX = 'releases';
export const DOWNLOADS = 'https://dl.getloadkit.com';
/** Pinned. The suite runner can be pointed at a local server with LOADKIT_API_BASE; a release must not be. */
const GATE = 'https://api.getloadkit.com/api/v1/device-suite/gate';
export const MAC_ARCHES = ['arm64', 'x64'] as const;
const NEEDED = ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'LOADKIT_RELEASE_BUCKET', 'LOADKIT_DEVICE_SUITE_TOKEN'] as const;

export interface S3Like { send(command: any): Promise<any> }
export interface ReleaseDeps {
  env: Record<string, string | undefined>;
  s3: S3Like;
  fetch: typeof fetch;
  platform: NodeJS.Platform;
  /** Runs one of Apple's checks; they write their verdict to stderr, so both streams come back. */
  tool: (cmd: string, args: string[]) => { ok: boolean; out: string };
  log: (line: string) => void;
}
export type Os = 'linux' | 'mac';
export interface Upload { name: string; key: string; type: string }
export interface Platform {
  os: Os;
  /** The feed's name in the release folder. */
  feed: string;
  /** Keys in the bucket. */
  beta: string; stable: string; good: string; withdrawn: string;
  /** Written once, like the versioned files. */
  saved: Upload;
  versioned: Upload[];
  /** The names the website links to. */
  downloads: Upload[];
}

const BINARY = 'application/octet-stream';
const DMG = 'application/x-apple-diskimage';

/** The download names never carry a version: the site links to them, and a Steam shortcut to the AppImage would break if
 *  an update renamed it. */
export function plan(version: string, only?: Os): Platform[] {
  const up = (name: string, type: string, as = name): Upload => ({ name, key: `${PREFIX}/${as}`, type });
  const appImage = `Loadkit-${version}.AppImage`;
  const platform = (os: Os, files: Upload[], downloads: Upload[]): Platform => {
    const feed = `latest-${os}.yml`;
    return { os, feed, saved: up(feed, 'text/yaml', `feeds/${version}-${os}.yml`), beta: `${PREFIX}/beta-${os}.yml`, stable: `${PREFIX}/${feed}`, good: `${PREFIX}/good-${os}.txt`,
      withdrawn: `${PREFIX}/feeds/${version}-${os}.withdrawn`, versioned: files, downloads };
  };
  return [
    platform('linux', [up(appImage, BINARY)], [up(appImage, BINARY, 'Loadkit-x86_64.AppImage')]),
    platform('mac',
      MAC_ARCHES.flatMap((a) => [up(`Loadkit-${version}-${a}.zip`, 'application/zip'), up(`Loadkit-${version}-${a}.dmg`, DMG)]),
      MAC_ARCHES.map((a) => up(`Loadkit-${version}-${a}.dmg`, DMG, `Loadkit-${a}.dmg`))),
  ].filter((p) => only === undefined || p.os === only);
}

export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('base64');

export function isNewer(candidate: string, baseline: string): boolean {
  const [a, b] = [candidate, baseline].map((v) => v.split('.').map(Number)) as [number[], number[]];
  const i = [0, 1, 2].find((n) => a[n] !== b[n]);
  return i !== undefined && a[i]! > b[i]!;
}

/** Only a real "not there" may count as one. A refused key or a dropped connection must stop the release instead. */
export async function orMissing<T>(request: Promise<T>): Promise<T | null> {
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
export async function requireSuitePass(sha: string, token: string, doFetch: typeof fetch): Promise<string> {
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

export const feedFiles = (feed: string) => parseFeed(feed).files as { url: string; sha512: string }[];
/** The files a feed names, with their hashes: two feeds that agree on this offer the same build. */
export const offered = (feed: string) => feedFiles(feed).map((f) => `${f.url} ${f.sha512}`).sort().join('\n');

/** `gate: false` is for a command that doesn't ask the gate, so doesn't need its token. */
export function requireSettings(env: ReleaseDeps['env'], { gate = true } = {}): void {
  const missing = NEEDED.filter((k) => !env[k] && (gate || k !== 'LOADKIT_DEVICE_SUITE_TOKEN'));
  if (missing.length > 0) throw new Error(`not set: ${missing.join(', ')}`);
}

export async function readObject(d: ReleaseDeps, Key: string): Promise<Buffer | null> {
  const got = await orMissing(d.s3.send(new GetObjectCommand({ Bucket: d.env.LOADKIT_RELEASE_BUCKET!, Key })));
  return got && Buffer.from(await got.Body.transformToByteArray());
}

export interface Feed { text: string; version: string; share: number; withdrawn: string[] }

/** A channel's feed, or null when it was never published. `share` is NaN if the feed has one that makes no sense. From the bucket, not the public address, which can answer with an
 *  older cached copy. */
export async function readFeed(d: ReleaseDeps, key: string): Promise<Feed | null> {
  const name = key.slice(PREFIX.length + 1);
  const bytes = await readObject(d, key);
  if (!bytes) {
    // Nothing in the bucket but something at the public address means this is not the bucket behind it.
    const res = await d.fetch(`${DOWNLOADS}/${key}`, { method: 'GET', cache: 'no-store' });
    if (res.status !== 404) throw new Error(`the bucket has no ${name}, but ${DOWNLOADS} answers ${res.status} for it. Check LOADKIT_RELEASE_BUCKET`);
    return null;
  }
  const text = bytes.toString('utf8');
  const { version, stagingPercentage, withdrawn = '' } = parseFeed(text) as { version?: string; stagingPercentage?: string; withdrawn?: string };
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`the published ${name} names no version`);
  const share = stagingPercentage === undefined ? 100 : Number(stagingPercentage);
  return { text, version, share: Number.isInteger(share) && share >= 0 && share <= 100 ? share : NaN, withdrawn: withdrawn.split(' ').filter(Boolean) };
}

/** Uploads one object, or says that it would. A name that is written again each release must not be served from an old
 *  cached copy. All carry their hash, so a later run can tell which file is there. */
export async function put(d: ReleaseDeps, dryRun: boolean | undefined, u: { key: string; type: string }, Body: Buffer | string, once = false): Promise<void> {
  if (dryRun) return d.log(`would upload ${u.key}`);
  const extra = { Metadata: { sha256: sha256(Buffer.from(Body)) }, ...(once ? {} : { CacheControl: 'no-cache' }) };
  await d.s3.send(new PutObjectCommand({ Bucket: d.env.LOADKIT_RELEASE_BUCKET!, Key: u.key, Body, ContentType: u.type, ...extra }));
  d.log(`uploaded ${u.key}`);
}

export async function live(d: ReleaseDeps, key: string, method: 'GET' | 'HEAD'): Promise<Response> {
  const res = await d.fetch(`${DOWNLOADS}/${key}`, { method, cache: 'no-store' });
  if (!res.ok) throw new Error(`${DOWNLOADS}/${key} answered ${res.status}`);
  return res;
}

/** Sets a line of a feed, or takes it out. */
function withLine(feed: string, key: string, value: string | null): string {
  const rest = feed.replace(new RegExp(`^${key}:.*\\n?`, 'm'), '').trimEnd();
  return value === null ? `${rest}\n` : `${rest}\n${key}: ${value}\n`;
}

/** electron-updater gives each install a fixed place from 0 to 100 and updates it when that is below the percentage, so
 *  raising the share keeps everyone who was already in. No line means everyone. */
export const withShare = (feed: string, share: number) => withLine(feed, 'stagingPercentage', share === 100 ? null : String(share));
/** The app leaves these versions as soon as it sees this line (src/main/updater/index.ts). */
export const withWithdrawn = (feed: string, versions: string[]) => withLine(feed, 'withdrawn', versions.length > 0 ? versions.join(' ') : null);

export async function readGood(d: ReleaseDeps, p: Platform): Promise<string[]> {
  return ((await readObject(d, p.good))?.toString('utf8') ?? '').split(/\s+/).filter(Boolean);
}

export async function putGood(d: ReleaseDeps, dryRun: boolean | undefined, p: Platform, versions: string[]): Promise<void> {
  await put(d, dryRun, { key: p.good, type: 'text/plain' }, `${versions.join(' ')}\n`);
}

/** The hash a file was uploaded with, if it is there and has one. */
export async function storedSha(d: ReleaseDeps, Key: string): Promise<string | undefined> {
  return (await orMissing(d.s3.send(new HeadObjectCommand({ Bucket: d.env.LOADKIT_RELEASE_BUCKET!, Key }))))?.Metadata?.sha256;
}

export async function refuseWithdrawn(d: ReleaseDeps, p: Platform, version: string): Promise<void> {
  if (await readObject(d, p.withdrawn)) throw new Error(`${version} was rolled back for ${p.os}. Release a new version`);
}

export async function putFeeds(feeds: Map<string, string>, dryRun: boolean | undefined, d: ReleaseDeps): Promise<void> {
  for (const [key, text] of feeds) await put(d, dryRun, { key, type: 'text/yaml' }, text);
  if (dryRun) return;
  for (const [key, text] of feeds) {
    if ((await (await live(d, key, 'GET')).text()) !== text) throw new Error(`${key} is not live yet, probably an old cached copy. Run this again`);
  }
}

/** The file as it is in the bucket now, if it is still the one its feed describes. */
export async function readRelease(d: ReleaseDeps, name: string, feed: string): Promise<Buffer> {
  const bytes = await readObject(d, `${PREFIX}/${name}`);
  if (!bytes || sha512(bytes) !== feedFiles(feed).find((f) => f.url === name)?.sha512) throw new Error(`${name} in the bucket is not the file its feed describes`);
  return bytes;
}

/** Points the website's fixed names at these files, and answers their hashes. */
export async function putDownloads(files: { upload: Upload; bytes: Buffer }[], dryRun: boolean | undefined, d: ReleaseDeps): Promise<Record<string, string>> {
  const shas: Record<string, string> = {};
  for (const { upload, bytes } of files) {
    const name = upload.key.slice(PREFIX.length + 1);
    shas[name] = sha256(bytes);
    await put(d, dryRun, upload, bytes);
    await put(d, dryRun, { key: `${upload.key}.sha256`, type: 'text/plain' }, `${shas[name]}  ${name}\n`);
  }
  if (!dryRun) {
    for (const [name, sha] of Object.entries(shas)) {
      const text = await (await live(d, `${PREFIX}/${name}.sha256`, 'GET')).text();
      if (!text.startsWith(sha)) throw new Error(`the feeds are right, but ${name} is still served from an old copy. Clear the cache, or run this again later`);
    }
  }
  return shas;
}

export function realDeps(): ReleaseDeps {
  const env = process.env;
  return {
    env,
    s3: new S3Client({ region: 'auto', endpoint: env.S3_ENDPOINT, credentials: { accessKeyId: env.S3_ACCESS_KEY_ID ?? '', secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '' } }),
    fetch,
    platform: process.platform,
    tool: (cmd, args) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8' });
      return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    },
    log: console.log,
  };
}
