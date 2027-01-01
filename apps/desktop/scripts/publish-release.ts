/**
 * Publishes a release to the beta channel, if verify accepts it and the controller suite passed. Never builds, bumps or
 * signs anything. release:promote takes it to the stable channel and the website's downloads afterwards.
 *
 *   pnpm --filter @novalite/loadkit-desktop run release:publish <folder> --commit <sha> [--dry-run] [--linux-only] [--force]
 *
 * --dry-run     every check, the read-only ones against the bucket included, and no upload
 * --linux-only  publish the AppImage alone; the Mac files can follow with a second run without it and with --force
 * --force       finish an upload that broke off, or add the Mac files. Only with the same files: never replaces a published one
 *
 * Needs a Mac unless --linux-only is given: only Apple's tools can say whether Gatekeeper accepts the .dmg files.
 * Everything private comes from the environment, never from this repository: S3_ENDPOINT, S3_ACCESS_KEY_ID,
 * S3_SECRET_ACCESS_KEY, LOADKIT_RELEASE_BUCKET and LOADKIT_DEVICE_SUITE_TOKEN.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import {
  MAC_ARCHES, feedFiles, isNewer, live, offered, orMissing, plan, put, readFeed, realDeps, refuseWithdrawn, requireSettings, requireSuitePass, sha256, sha512,
  type ReleaseDeps,
} from './release-bucket';
// @ts-expect-error plain .mjs helper without types
import { parseFeed, verifyRelease } from './release-files.mjs';

export interface PublishOptions { folder: string; commit: string; dryRun?: boolean; linuxOnly?: boolean; force?: boolean }

function requireNotarized(path: string, tool: ReleaseDeps['tool']): void {
  const stapled = tool('xcrun', ['stapler', 'validate', path]);
  if (!stapled.ok) throw new Error(`${path} carries no notarization ticket\n${stapled.out}`);
  const gate = tool('spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', path]);
  // "accepted" alone is not enough: a Mac with the checks turned off says it too.
  if (!gate.ok || !/: accepted$/m.test(gate.out) || !/^source=Notarized Developer ID$/m.test(gate.out)) {
    throw new Error(`Gatekeeper does not report ${path} as notarized\n${gate.out}`);
  }
}

export async function publish(o: PublishOptions, d: ReleaseDeps): Promise<void> {
  requireSettings(d.env);
  if (!o.linuxOnly && d.platform !== 'darwin') throw new Error('checking the Mac files needs a Mac. Use one, or --linux-only');

  // --- 1. Every check, before the first upload
  const { version } = verifyRelease(o.folder, { linuxOnly: o.linuxOnly, commit: o.commit }) as { version: string };
  const platforms = plan(version, o.linuxOnly ? 'linux' : undefined);
  const appImage = platforms[0]!.versioned[0]!;
  // What was checked is what goes up: from here on nothing is read from the folder again, except by Apple's tools.
  const bytes = new Map<string, Buffer>();
  for (const p of platforms) for (const u of [...p.versioned, p.saved]) bytes.set(u.name, readFileSync(join(o.folder, u.name)));
  const feedText = (feed: string) => bytes.get(feed)!.toString('utf8');
  for (const p of platforms) {
    for (const f of feedFiles(feedText(p.feed))) {
      if (sha512(bytes.get(f.url)!) !== f.sha512) throw new Error(`${f.url} changed while it was being checked`);
    }
  }
  if (!o.linuxOnly) for (const a of MAC_ARCHES) requireNotarized(join(o.folder, `Loadkit-${version}-${a}.dmg`), d.tool);
  d.log(`controller suite: ${await requireSuitePass(sha256(bytes.get(appImage.name)!), d.env.LOADKIT_DEVICE_SUITE_TOKEN!, d.fetch)}`);
  const alreadyUp = new Set<string>();
  for (const p of platforms) {
    await refuseWithdrawn(d, p, version);
    // Stable too, so beta is never behind it: a beta user must not wait for a build everyone else has.
    for (const key of [p.beta, p.stable]) {
      const published = await readFeed(d, key);
      if (!published) continue;
      const name = key.slice(key.lastIndexOf('/') + 1);
      // Installed copies only move up, so an equal or older version would reach nobody.
      if (isNewer(published.version, version) || (published.version === version && !o.force)) {
        throw new Error(`${name} already offers ${published.version}, and ${version} is not newer`);
      }
      if (published.version === version && offered(published.text) !== offered(feedText(p.feed))) {
        throw new Error(`${name} already offers a different build of ${version}. Copies that have it would never update, so release a new version`);
      }
    }
    for (const u of [...p.versioned, p.saved]) {
      const there = await orMissing(d.s3.send(new HeadObjectCommand({ Bucket: d.env.LOADKIT_RELEASE_BUCKET!, Key: u.key })));
      if (!there) continue;
      if (!o.force) throw new Error(`${u.key} is already published. --force finishes a broken upload`);
      if (there.Metadata?.sha256 !== sha256(bytes.get(u.name)!)) throw new Error(`${u.key} is already published and is not known to be this file. Release a new version`);
      alreadyUp.add(u.key);
    }
  }

  // --- 2. In the order that fails safest: files, then the beta feed that names them. Until a feed goes up, nobody gets
  //        anything new. The stable channel and the website's downloads are not touched here.
  for (const p of platforms) for (const u of p.versioned) if (!alreadyUp.has(u.key)) await put(d, o.dryRun, u, bytes.get(u.name)!, true);
  if (!o.dryRun) for (const p of platforms) for (const u of p.versioned) await live(d, u.key, 'HEAD');
  for (const p of platforms) await put(d, o.dryRun, { key: p.beta, type: 'text/yaml' }, bytes.get(p.feed)!);
  if (!o.dryRun) {
    for (const p of platforms) {
      const text = await (await live(d, p.beta, 'GET')).text();
      if (offered(text) !== offered(feedText(p.feed))) {
        throw new Error(`the live beta-${p.os}.yml offers ${parseFeed(text).version}, not this build of ${version}. If that is an old cached copy, run this again with --force`);
      }
    }
  }
  // Only now: release:promote takes a saved feed as proof that the build reached beta.
  for (const p of platforms) if (!alreadyUp.has(p.saved.key)) await put(d, o.dryRun, p.saved, bytes.get(p.feed)!, true);
  d.log(o.dryRun ? `\n${version} is ready for beta. Nothing was uploaded.`
    : `\nPublished ${version} to beta. When it has held up there: release:promote ${version} --share 10`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { commit: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'linux-only': { type: 'boolean' }, force: { type: 'boolean' } },
  });
  if (positionals.length !== 1 || !/^[0-9a-f]{40}$/.test(values.commit ?? '')) {
    throw new Error('usage: release:publish <folder> --commit <40-character sha> [--dry-run] [--linux-only] [--force]');
  }
  // pnpm runs this from the package folder; a relative path means the folder the command was typed in.
  const folder = resolve(process.env.INIT_CWD ?? process.cwd(), positionals[0]!);
  await publish({ folder, commit: values.commit!, dryRun: values['dry-run'], linuxOnly: values['linux-only'], force: values.force }, realDeps());
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(`release:publish: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
