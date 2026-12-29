#!/usr/bin/env node
// Ties the files of a release to the commit they were built from. No keys, no network.
//
//   node scripts/release-files.mjs record <dir>
//     Writes <dir>/linux-build-record.json next to the AppImage and latest-linux.yml, in the shape
//     sign-mac-ci.sh gives mac-build-record.json. The commit is the checkout's HEAD, which must have no changes.
//
//   node scripts/release-files.mjs verify <dir> [--linux-only]
//     Fails unless the Linux and Mac files in <dir> come from one commit and one version, every file is the one its
//     record names, both update feeds describe those exact files, and the Mac build is signed.
//
// verify finds mix-ups and damaged downloads. It can't prove who made a file: the records aren't signed.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLATFORMS = {
  linux: { record: 'linux-build-record.json', feed: 'latest-linux.yml', files: (v) => [`Loadkit-${v}.AppImage`] },
  mac: {
    record: 'mac-build-record.json',
    feed: 'latest-mac.yml',
    files: (v) => ['x64.zip', 'arm64.zip', 'x64.dmg', 'arm64.dmg'].map((end) => `Loadkit-${v}-${end}`),
  },
};

function readText(dir, name) {
  const path = join(dir, name);
  if (!existsSync(path)) throw new Error(`${name} is missing`);
  return readFileSync(path, 'utf8');
}

function hashes(dir, name) {
  const path = join(dir, name);
  if (!existsSync(path)) throw new Error(`${name} is missing`);
  const bytes = readFileSync(path);
  const hash = (kind, as) => createHash(kind).update(bytes).digest(as);
  return { size: bytes.length, sha256: hash('sha256', 'hex'), sha512: hash('sha512', 'base64') };
}

/** Reads the update feed the pack step and sign-mac-ci.sh write: top-level keys, and a flat list under `files:`. */
export function parseFeed(text) {
  const top = {};
  const files = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\s*)(- )?(\w+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, indent, dash, key, raw] = m;
    const value = raw.replace(/^(['"])(.*)\1$/, '$2');
    if (dash) files.push({ [key]: value });
    else if (indent === '') top[key] = value;
    else if (files.length > 0) files[files.length - 1][key] = value;
  }
  return { ...top, files };
}

function checkFeed(dir, platform, version) {
  const { feed, files } = PLATFORMS[platform];
  const parsed = parseFeed(readText(dir, feed));
  if (parsed.version !== version) throw new Error(`${feed} is for version ${parsed.version}, not ${version}`);
  const names = files(version);
  const listed = parsed.files.map((f) => f.url);
  if ([...listed].sort().join() !== [...names].sort().join()) {
    throw new Error(`${feed} lists ${listed.join(', ') || 'no files'}, expected ${names.join(', ')}`);
  }
  for (const entry of parsed.files) {
    const got = hashes(dir, entry.url);
    if (entry.sha512 !== got.sha512 || Number(entry.size) !== got.size) throw new Error(`${entry.url} is not the file ${feed} describes`);
  }
  // Older updaters read only these two.
  const main = parsed.files.find((f) => f.url === parsed.path);
  if (!main || main.sha512 !== parsed.sha512) throw new Error(`${feed}: path and sha512 do not match its file list`);
}

export function recordLinux(dir, { version, gitSha, now = new Date() }) {
  if (!/^[0-9a-f]{40}$/.test(gitSha)) throw new Error('could not read the commit');
  checkFeed(dir, 'linux', version);
  const files = Object.fromEntries(PLATFORMS.linux.files(version).map((name) => [name, hashes(dir, name).sha256]));
  const record = { version, gitSha, builtAt: now.toISOString(), files };
  writeFileSync(join(dir, PLATFORMS.linux.record), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

function checkPlatform(dir, platform) {
  const { record: recordName, files } = PLATFORMS[platform];
  const record = JSON.parse(readText(dir, recordName));
  if (!/^\d+\.\d+\.\d+$/.test(record.version ?? '')) throw new Error(`${recordName} has no valid version`);
  if (!/^[0-9a-f]{40}$/.test(record.gitSha ?? '')) throw new Error(`${recordName} has no valid commit`);
  if (platform === 'mac' && record.signed !== true) throw new Error('the Mac build is not signed: it is a rehearsal');
  for (const name of files(record.version)) {
    if (record.files?.[name] !== hashes(dir, name).sha256) throw new Error(`${name} is not the file ${recordName} names`);
  }
  checkFeed(dir, platform, record.version);
  return record;
}

export function verifyRelease(dir, { linuxOnly = false } = {}) {
  const linux = checkPlatform(dir, 'linux');
  if (!linuxOnly) {
    const mac = checkPlatform(dir, 'mac');
    if (mac.version !== linux.version) throw new Error(`Linux is version ${linux.version} and Mac is ${mac.version}`);
    if (mac.gitSha !== linux.gitSha) throw new Error(`Linux was built from ${linux.gitSha} and Mac from ${mac.gitSha}`);
  }
  return { version: linux.version, gitSha: linux.gitSha };
}

function git(...args) {
  const r = spawnSync('git', args, { cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed`);
  return r.stdout.trim();
}

function main([command, dir, ...flags]) {
  if (!dir || !['record', 'verify'].includes(command) || flags.some((f) => command !== 'verify' || f !== '--linux-only')) {
    throw new Error('usage: release-files.mjs record <dir> | verify <dir> [--linux-only]');
  }
  if (command === 'record') {
    if (git('status', '--porcelain')) throw new Error('the checkout has changes, so no commit describes this build');
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(JSON.stringify(recordLinux(resolve(dir), { version, gitSha: git('rev-parse', 'HEAD') }), null, 2));
  } else {
    const linuxOnly = flags.length > 0;
    const { version, gitSha } = verifyRelease(resolve(dir), { linuxOnly });
    console.log(`${linuxOnly ? 'Linux files' : 'Linux and Mac files'} OK: Loadkit ${version} from ${gitSha}`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`release-files: ${err.message}`);
    process.exit(1);
  }
}
