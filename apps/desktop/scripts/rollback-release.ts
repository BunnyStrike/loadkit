/**
 * Takes a bad version back: both channels offer the last good build again, installs of the bad version go back to it, and so
 * do the website's downloads. The bad version can't be published or promoted again.
 *
 *   pnpm --filter @novalite/loadkit-desktop run release:rollback <bad version> [--platform linux|mac] [--dry-run] [--site <file>]
 *
 * --platform  one system alone
 * --dry-run   every check and no upload
 * --site      the download page's releases.ts, to write the good version and hashes into. Not with --platform
 *
 * The good build is the last one stable had for everyone. If the bad version only got to beta, it is what stable offers now.
 * Safe to run again after it stopped halfway. It asks no gate: the good build passed when it went out, and this has to work
 * when the gate is down. Same settings as release:publish, without the suite token. Doesn't need a Mac.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { rewriteSite } from './promote-release';
import {
  isNewer, live, plan, put, putDownloads, putFeeds, readFeed, readRelease, realDeps, requireSettings, withShare, withWithdrawn,
  type Os, type Platform, type ReleaseDeps,
} from './release-bucket';

export interface RollbackOptions { version: string; platform?: Os; dryRun?: boolean; site?: string }

/** Answers the good version and the website's hashes, or null when this system never offered the bad version. */
async function rollbackOne(p: Platform, bad: string, dryRun: boolean | undefined, d: ReleaseDeps): Promise<{ good: string; shas: Record<string, string> } | null> {
  const stable = await readFeed(d, p.stable);
  const beta = await readFeed(d, p.beta);
  const again = stable?.withdrawn.includes(bad) ?? false;
  if (!again && stable?.version !== bad && beta?.version !== bad) return null;
  const wasStable = stable?.version === bad;
  const good = wasStable ? await readFeed(d, p.previous) : stable;
  if (!good || !isNewer(bad, good.version)) throw new Error(`no older build is kept to go back to. Pause ${bad} and release a new version`);
  const files = plan(good.version, p.os)[0]!;
  for (const u of files.versioned) await live(d, u.key, 'HEAD');

  const withdrawn = [...new Set([...(stable?.withdrawn ?? []), bad])];
  // Stable names the bad version even if it never offered it: someone may have left beta with it installed.
  const feeds = new Map([[p.stable, withWithdrawn(good.text, withdrawn)]]);
  // A newer beta stays. Installs of the bad version move up to it.
  if (beta?.version === bad) feeds.set(p.beta, withWithdrawn(withShare(good.text, 100), withdrawn));
  d.log(`${p.os}: ${bad} -> ${good.version} (${[...feeds.keys()].join(', ')})`);
  await putFeeds(feeds, dryRun, d);
  await put(d, dryRun, { key: p.withdrawn, type: 'text/plain' }, `${bad}\n`);

  // The website only ever offers a build that everyone gets, so it has the bad one only if stable did. `again` is for a run
  // that stopped in between.
  if (good.share !== 100 || !(wasStable || again)) return { good: good.version, shas: {} };
  const downloads = [];
  for (const upload of files.downloads) downloads.push({ upload, bytes: await readRelease(d, upload.name, good.text) });
  return { good: good.version, shas: await putDownloads(downloads, dryRun, d) };
}

export async function rollback(o: RollbackOptions, d: ReleaseDeps): Promise<void> {
  requireSettings(d.env, { gate: false });
  const { version: bad } = o;
  if (!/^\d+\.\d+\.\d+$/.test(bad)) throw new Error(`${bad} is not a version`);
  // The page has one version for all its downloads.
  if (o.site !== undefined && o.platform) throw new Error('--site needs both platforms');
  const site = o.site === undefined ? null : readFileSync(o.site, 'utf8');

  const done: { good: string; shas: Record<string, string> }[] = [];
  const errors: string[] = [];
  // One system at a time: trouble with one must not keep the other on a bad build.
  for (const p of plan(bad, o.platform)) {
    try {
      const result = await rollbackOne(p, bad, o.dryRun, d);
      if (result) done.push(result);
      else d.log(`${p.os}: doesn't offer ${bad}, left alone`);
    } catch (err) {
      errors.push(`${p.os}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (errors.length > 0) throw new Error(`not everything is rolled back. ${errors.join('. ')}`);
  if (done.length === 0) throw new Error(`no channel offers ${bad}, so there is nothing to roll back`);

  const shas = Object.assign({}, ...done.map((r) => r.shas)) as Record<string, string>;
  d.log(o.dryRun ? '\nEverything checks out. Nothing was uploaded.' : `\n${bad} is withdrawn. Installs that have it go back at their next start.`);
  for (const [name, sha] of Object.entries(shas)) d.log(`${sha}  ${name}`);
  if (site === null) return;
  const [first] = done;
  if (Object.keys(shas).length !== 3 || done.some((r) => r.good !== first!.good)) throw new Error('the rollback is done, but the site file is unchanged: its downloads don\'t all go to one version');
  const text = rewriteSite(site, first!.good, shas);
  if (!o.dryRun) writeFileSync(o.site!, text);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { platform: { type: 'string' }, 'dry-run': { type: 'boolean' }, site: { type: 'string' } },
  });
  const { platform } = values;
  if (positionals.length !== 1 || (platform !== undefined && platform !== 'linux' && platform !== 'mac')) {
    throw new Error('usage: release:rollback <bad version> [--platform linux|mac] [--dry-run] [--site <file>]');
  }
  await rollback({
    version: positionals[0]!, platform, dryRun: values['dry-run'],
    // pnpm runs this from the package folder; a relative path means the folder the command was typed in.
    site: values.site && resolve(process.env.INIT_CWD ?? process.cwd(), values.site),
  }, realDeps());
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(`release:rollback: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
