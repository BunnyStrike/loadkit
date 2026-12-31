/**
 * Takes a build from beta to the stable channel, to a share of installs first and then to everyone. Uploads no new build:
 * it copies the feed that release:publish saved, so stable gets exactly the files beta had.
 *
 *   pnpm --filter @novalite/loadkit-desktop run release:promote <version> --share <0-100> [--platform linux|mac] [--dry-run] [--site <file>]
 *
 * --share     the percentage of installs that get it. The first time 1 to 99, then higher. 100 is everyone, and also moves
 *             the website's downloads. 0 pauses, at any point: nobody else gets it, and copies that
 *             have it keep it. Pausing asks no gate, so it works when the build turns out bad
 * --platform  one system alone, for a build whose Mac files came later
 * --dry-run   every check and no upload
 * --site      the download page's releases.ts, to write the new version and hashes into. Only with --share 100
 *
 * Safe to run again after it stopped halfway. Same environment settings as release:publish. Doesn't need a Mac.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  PREFIX, feedFiles, isNewer, live, offered, plan, put, readFeed, readObject, realDeps, requireSettings, requireSuitePass, sha256, sha512,
  type Os, type ReleaseDeps,
} from './release-bucket';

export interface PromoteOptions { version: string; share: number; platform?: Os; dryRun?: boolean; site?: string }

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

/** electron-updater gives each install a fixed place from 0 to 100 and updates it when that is below the percentage, so
 *  raising the share keeps everyone who was already in. No line means everyone. */
export function withShare(feed: string, share: number): string {
  const rest = feed.replace(/^stagingPercentage:.*\n?/m, '').trimEnd();
  return share === 100 ? `${rest}\n` : `${rest}\nstagingPercentage: ${share}\n`;
}

async function putFeeds(feeds: Map<string, string>, dryRun: boolean | undefined, d: ReleaseDeps): Promise<void> {
  for (const [key, text] of feeds) await put(d, dryRun, { key, type: 'text/yaml' }, text);
  if (dryRun) return;
  for (const [key, text] of feeds) {
    if ((await (await live(d, key, 'GET')).text()) !== text) throw new Error(`${key} is not live yet, probably an old cached copy. Run this again`);
  }
}

/** The emergency brake, so it needs nothing but the feed that is out: no gate, no files, no saved feed. Without a platform it
 *  pauses wherever stable offers the version. */
async function pause({ version, platform, dryRun }: PromoteOptions, d: ReleaseDeps): Promise<void> {
  let paused = 0;
  let hadEveryone = false;
  const errors: string[] = [];
  // One system at a time: trouble with one feed must not keep the other from being paused.
  for (const p of plan(version, platform)) {
    try {
      const now = await readFeed(d, p.stable);
      if (now?.version !== version) continue;
      d.log(`${p.os}: ${version} for ${now.share}% -> paused`);
      await putFeeds(new Map([[p.stable, withShare(now.text, 0)]]), dryRun, d);
      paused += 1;
      hadEveryone ||= now.share === 100;
    } catch (err) {
      errors.push(`${p.os}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (errors.length > 0) throw new Error(`not everything is paused. ${errors.join('. ')}`);
  if (paused === 0) throw new Error(`stable doesn't offer ${version}, so there is nothing to pause`);
  d.log(dryRun ? '\nEverything checks out. Nothing was uploaded.' : `\n${version} is paused. Installs that have it keep it.`);
  if (hadEveryone) d.log(`The website still offers ${version} to new visitors. That only changes when another version reaches 100%.`);
}

export async function promote(o: PromoteOptions, d: ReleaseDeps): Promise<void> {
  requireSettings(d.env, { gate: o.share !== 0 });
  const { version, share } = o;
  const everyone = share === 100;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${version} is not a version`);
  if (!Number.isInteger(share) || share < 0 || share > 100) throw new Error('--share needs a whole number from 0 to 100');
  // The page has one version for all its downloads.
  if (o.site !== undefined && (!everyone || o.platform)) throw new Error('--site needs --share 100 and both platforms');

  if (share === 0) return pause(o, d);

  // --- 1. Every check, before the first upload
  const platforms = plan(version, o.platform);
  const feeds = new Map<string, string>();
  const savedFeed = async (key: string, os: Os) => {
    const text = (await readObject(d, key))?.toString('utf8');
    if (text === undefined) throw new Error(`${version} never reached beta for ${os}, or release:publish didn't finish${o.platform ? '' : '. --platform promotes one system alone'}`);
    return text;
  };
  for (const p of platforms) {
    const saved = await savedFeed(p.saved.key, p.os);
    const now = await readFeed(d, p.stable);
    if (now && isNewer(now.version, version)) throw new Error(`stable already offers ${now.version} for ${p.os}, and ${version} is older`);
    if (now && Number.isNaN(now.share)) throw new Error(`the published ${p.feed} has no valid share`);
    if (now?.version === version) {
      if (offered(now.text) !== offered(saved)) throw new Error(`stable offers a different build of ${version} for ${p.os}`);
      if (now.share === 100 && !everyone) throw new Error(`everyone on ${p.os} already gets ${version}. A share can't take it back`);
      if (now.share === 0 && everyone) throw new Error(`${version} is paused for ${p.os}. Give it to a share first`);
    } else if (everyone) {
      throw new Error(`stable doesn't have ${version} yet for ${p.os}. Start with a share from 1 to 99`);
    }
    d.log(`${p.os}: ${now ? `${now.version} for ${now.share}%` : 'nothing'} -> ${version} for ${share}%`);
    // All of them, the .zip files Mac installs update from included.
    for (const u of p.versioned) await live(d, u.key, 'HEAD');
    feeds.set(p.stable, withShare(saved, share));
  }

  /** The file as it is in the bucket now, if it is still the one its feed describes. */
  const read = async (name: string, feed: string): Promise<Buffer> => {
    const bytes = await readObject(d, `${PREFIX}/${name}`);
    if (!bytes || sha512(bytes) !== feedFiles(feed).find((f) => f.url === name)?.sha512) throw new Error(`${name} in the bucket is not the file its feed describes`);
    return bytes;
  };
  const linux = plan(version, 'linux')[0]!;
  const appImage = linux.versioned[0]!.name;
  const bytes = new Map([[appImage, await read(appImage, await savedFeed(linux.saved.key, 'linux'))]]);
  // A pass can be withdrawn after the build went to beta. The suite only knows builds by their AppImage.
  d.log(`controller suite: ${await requireSuitePass(sha256(bytes.get(appImage)!), d.env.LOADKIT_DEVICE_SUITE_TOKEN!, d.fetch)}`);
  const downloads = everyone ? platforms.flatMap((p) => p.downloads.map((u) => ({ ...u, feed: feeds.get(p.stable)! }))) : [];
  for (const u of downloads) if (!bytes.has(u.name)) bytes.set(u.name, await read(u.name, u.feed));
  const shas = Object.fromEntries(downloads.map((u) => [u.key.slice(PREFIX.length + 1), sha256(bytes.get(u.name)!)]));
  const site = o.site === undefined ? null : rewriteSite(readFileSync(o.site, 'utf8'), version, shas);

  // --- 2. The feeds, then the website's downloads once the feeds are seen live
  await putFeeds(feeds, o.dryRun, d);
  for (const u of downloads) {
    const name = u.key.slice(PREFIX.length + 1);
    await put(d, o.dryRun, u, bytes.get(u.name)!);
    await put(d, o.dryRun, { key: `${u.key}.sha256`, type: 'text/plain' }, `${shas[name]}  ${name}\n`);
  }
  if (!o.dryRun) {
    for (const [name, sha] of Object.entries(shas)) {
      const text = await (await live(d, `${PREFIX}/${name}.sha256`, 'GET')).text();
      if (!text.startsWith(sha)) throw new Error(`${version} is out, but ${name} is still served from an old copy. Clear the cache, or run this again later`);
    }
    if (site !== null) writeFileSync(o.site!, site);
  }

  d.log(o.dryRun ? '\nEverything checks out. Nothing was uploaded.' : `\nStable now offers ${version} to ${everyone ? 'everyone' : `${share}% of installs`}.`);
  if (everyone) d.log('The download page needs these:');
  for (const [name, sha] of Object.entries(shas)) d.log(`${sha}  ${name}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { share: { type: 'string' }, platform: { type: 'string' }, 'dry-run': { type: 'boolean' }, site: { type: 'string' } },
  });
  const { platform } = values;
  if (positionals.length !== 1 || !/^\d+$/.test(values.share ?? '') || (platform !== undefined && platform !== 'linux' && platform !== 'mac')) {
    throw new Error('usage: release:promote <version> --share <0-100> [--platform linux|mac] [--dry-run] [--site <file>]');
  }
  await promote({
    version: positionals[0]!, share: Number(values.share), platform, dryRun: values['dry-run'],
    // pnpm runs this from the package folder; a relative path means the folder the command was typed in.
    site: values.site && resolve(process.env.INIT_CWD ?? process.cwd(), values.site),
  }, realDeps());
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(`release:promote: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
