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
 * The good build is the last one stable had for everyone and that wasn't paused. If the bad version only got to beta, beta gets
 * what stable offers now. A version no channel offers any more can be rolled back too, for the installs that still have it.
 * Safe to run again after it stopped halfway. It asks no gate: the good build passed when it went out, and this has to work
 * when the gate is down. Same settings as release:publish, without the suite token. Doesn't need a Mac.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { rewriteSite } from './promote-release';
import {
  PREFIX, isNewer, live, plan, put, putDownloads, putFeeds, putGood, readFeed, readGood, readObject, readRelease, realDeps, requireSettings, sha256,
  storedSha, withShare, withWithdrawn,
  type Os, type Platform, type ReleaseDeps,
} from './release-bucket';

export interface RollbackOptions { version: string; platform?: Os; dryRun?: boolean; site?: string }

/** What the website has to offer on this system, with the hashes of its files. */
interface Website { version: string; shas: Record<string, string> }

/** Answers false when this system never had the bad version. */
async function rollbackOne(p: Platform, bad: string, o: RollbackOptions, d: ReleaseDeps): Promise<Website | null | false> {
  const stable = await readFeed(d, p.stable);
  const beta = await readFeed(d, p.beta);
  // Also a version no channel offers any more: installs can still have it, and it must not go out again.
  if (stable?.version !== bad && beta?.version !== bad && !(await readObject(d, p.saved.key))) return false;

  // First, so that it can't go out again even if nothing below can be done.
  await put(d, o.dryRun, { key: p.withdrawn, type: 'text/plain' }, `${bad}\n`);

  const listed = await readGood(d, p);
  const older = listed.filter((v) => v !== bad).sort((a, b) => (isNewer(a, b) ? -1 : 1))[0];
  const lastGood = async (): Promise<{ version: string; text: string }> => {
    const text = older && (await readObject(d, plan(older, p.os)[0]!.saved.key))?.toString('utf8');
    if (!text) throw new Error(`no good build is kept to go back to. ${bad} can't be promoted any more, but installs that have it keep it. Release a new version, and pause ${bad} if stable offers it`);
    return { version: older, text };
  };

  // --- The feeds. Both name the bad version, also where they never offered it: that is what moves installs off it.
  const feeds = new Map<string, string>();
  // Both lists go in both feeds: publishing to beta writes a feed without one.
  const withdrawn = [...new Set([...(stable?.withdrawn ?? []), ...(beta?.withdrawn ?? []), bad])];
  const moves: string[] = [];
  if (stable) {
    const to = stable.version === bad ? await lastGood() : stable;
    if (to !== stable) moves.push(to.version);
    feeds.set(p.stable, withWithdrawn(to.text, withdrawn));
  }
  // A newer beta stays. Installs of the bad version move up to it.
  if (beta && !isNewer(beta.version, bad)) {
    // What stable offers, for a share or for everyone, was in beta before. Not if it is paused.
    const to = beta.version !== bad ? beta : stable && stable.version !== bad && stable.share > 0 ? stable : await lastGood();
    if (to !== beta) moves.push(to.version);
    feeds.set(p.beta, withWithdrawn(to === beta ? to.text : withShare(to.text, 100), withdrawn));
  }
  for (const v of new Set(moves)) for (const u of plan(v, p.os)[0]!.versioned) await live(d, u.key, 'HEAD');
  d.log(`${p.os}: ${bad} -> ${moves.length > 0 ? [...new Set(moves)].join(' and ') : 'withdrawn, no channel offered it'}`);
  await putFeeds(feeds, o.dryRun, d);
  if (listed.includes(bad)) await putGood(d, o.dryRun, p, listed.filter((v) => v !== bad));

  // --- The website. It has the bad build if that ever got to everyone, in part if an upload broke off.
  let hasBad = false;
  for (const u of p.downloads) {
    const sha = await storedSha(d, `${PREFIX}/${u.name}`);
    const shown = (await readObject(d, `${u.key}.sha256`))?.toString('utf8').slice(0, 64);
    hasBad ||= sha === undefined || sha === shown || sha === (await storedSha(d, u.key));
  }
  if (!hasBad && o.site === undefined) return null;
  const to = stable && stable.version !== bad && stable.share === 100 ? stable : await lastGood().catch((err: unknown) => { if (hasBad) throw err; return null; });
  if (!to) return null;
  const files = [];
  for (const upload of plan(to.version, p.os)[0]!.downloads) files.push({ upload, bytes: await readRelease(d, upload.name, to.text) });
  if (hasBad) return { version: to.version, shas: await putDownloads(files, o.dryRun, d) };
  const shas = Object.fromEntries(files.map((f) => [f.upload.key.slice(PREFIX.length + 1), sha256(f.bytes)]));
  for (const [file, sha] of Object.entries(shas)) {
    if (!(await readObject(d, `${PREFIX}/${file}.sha256`))?.toString('utf8').startsWith(sha)) return null;
  }
  return { version: to.version, shas };
}

export async function rollback(o: RollbackOptions, d: ReleaseDeps): Promise<void> {
  requireSettings(d.env, { gate: false });
  const { version: bad } = o;
  if (!/^\d+\.\d+\.\d+$/.test(bad)) throw new Error(`${bad} is not a version`);
  // The page has one version for all its downloads.
  if (o.site !== undefined && o.platform) throw new Error('--site needs both platforms');
  const site = o.site === undefined ? null : readFileSync(o.site, 'utf8');

  // Before the first upload, whether the file can take the result.
  if (site !== null) rewriteSite(site, bad, Object.fromEntries(plan(bad).flatMap((p) => p.downloads.map((u) => [u.key.slice(PREFIX.length + 1), '']))));

  const results: (Website | null)[] = [];
  const errors: string[] = [];
  // One system at a time: trouble with one must not keep the other on a bad build.
  for (const p of plan(bad, o.platform)) {
    try {
      const result = await rollbackOne(p, bad, o, d);
      if (result === false) d.log(`${p.os}: never had ${bad}, left alone`);
      else results.push(result);
    } catch (err) {
      errors.push(`${p.os}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (errors.length > 0) throw new Error(`not everything is rolled back. ${errors.join('. ')}`);
  if (results.length === 0) throw new Error(`${bad} was never published, so there is nothing to roll back`);

  d.log(o.dryRun ? '\nEverything checks out. Nothing was uploaded.' : `\n${bad} is withdrawn. Installs that have it leave it at their next start.`);
  const web = results.filter((r) => r !== null);
  const shas = Object.assign({}, ...web.map((r) => r.shas)) as Record<string, string>;
  for (const [name, sha] of Object.entries(shas)) d.log(`${sha}  ${name}`);
  if (site === null) return;
  const version = web[0]?.version;
  if (version === undefined || Object.keys(shas).length !== 3 || web.some((r) => r.version !== version)) {
    return d.log('The site file is unchanged: the website doesn\'t offer one good version for every system. Check it by hand.');
  }
  if (!o.dryRun) writeFileSync(o.site!, rewriteSite(site, version, shas));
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
