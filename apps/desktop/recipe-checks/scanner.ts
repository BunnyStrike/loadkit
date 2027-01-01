// The malware scan in check 4, done by ClamAV on this computer. Nothing is uploaded anywhere.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Resolves to what was found, by path; empty when clean. Throws unless every one of the files was scanned. */
export type Scan = (paths: string[]) => Promise<Map<string, string>>;
export type Run = (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;

/** A background service has a bare PATH, so Homebrew's folders are looked at too. */
const LOCATIONS = ['clamscan', '/opt/homebrew/bin/clamscan', '/usr/local/bin/clamscan', '/usr/bin/clamscan'];
/** Where freshclam keeps signatures: Linux, Homebrew on Apple silicon, Homebrew on Intel. */
const SIGNATURES = ['/var/lib/clamav', '/opt/homebrew/var/lib/clamav', '/usr/local/var/lib/clamav'];
const MAX_SIGNATURE_AGE_DAYS = 14;
/** ClamAV calls anything past its limits clean, so they sit above the most the app will unpack (zip.ts) and
 *  there is no time limit inside it: running into ours is an error instead. */
const LIMITS = ['--max-filesize=300M', '--max-scansize=1200M', '--max-scantime=0', '--alert-exceeds-max=yes', '--alert-encrypted=yes'];
const INSTALL = 'Install ClamAV (Mac: brew install clamav, Linux: the clamav package), then run freshclam';

const run: Run = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: 600_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
    if (error && typeof error.code !== 'number') reject(error);
    else resolve({ code: error ? Number(error.code) : 0, stdout });
  });
});

/** Fails unless a scanner with recent signatures is present: a scan that did not happen is not a pass. */
export async function clamScanner(options: { run?: Run; now?: Date; exists?: (path: string) => boolean } = {}): Promise<Scan> {
  const exec = options.run ?? run, exists = options.exists ?? existsSync;
  // The scanner runs happily on whatever it has, so a half-finished update would pass for a real scan.
  const has = (dir: string, name: string) => exists(`${dir}/${name}.cvd`) || exists(`${dir}/${name}.cld`);
  const signatures = SIGNATURES.find((dir) => has(dir, 'main') && has(dir, 'daily'));
  let command: string | undefined, version = '';
  for (const candidate of LOCATIONS) {
    if (candidate.startsWith('/') && !exists(candidate)) continue;
    try { version = (await exec(candidate, ['--version', ...(signatures ? [`--database=${signatures}`] : [])])).stdout.trim(); command = candidate; break; } catch { /* try the next place */ }
  }
  if (!command) throw new Error(`no malware scanner found. ${INSTALL}`);
  if (!signatures) throw new Error(`the malware scanner has no complete set of signatures. ${INSTALL}`);
  // "ClamAV 1.5.5/27400/Thu Dec 31 09:26:11 2026".
  const built = Date.parse(`${version.split('/')[2] ?? ''} UTC`);
  if (Number.isNaN(built)) throw new Error(`could not tell how old the malware signatures are. ${INSTALL}`);
  if ((options.now ?? new Date()).getTime() - built > MAX_SIGNATURE_AGE_DAYS * 86_400_000)
    throw new Error(`the malware signatures are more than ${MAX_SIGNATURE_AGE_DAYS} days old. Run freshclam`);
  const scanner = command;
  return async (paths) => {
    const { code, stdout } = await exec(scanner, [`--database=${signatures}`, '--no-summary', ...LIMITS, '--', ...paths]);
    if (code !== 0 && code !== 1) throw new Error(`the malware scan did not finish (exit code ${code})`);
    // One line for each file. A file without one was not scanned, whatever the exit code says.
    const answers = new Map(stdout.split('\n').flatMap((line) => {
      const at = line.lastIndexOf(': ');
      return at < 0 ? [] : [[line.slice(0, at), line.slice(at + 2).trim()] as const];
    }));
    const found = new Map<string, string>();
    for (const path of paths) {
      const answer = answers.get(path);
      if (answer?.endsWith(' FOUND')) found.set(path, answer.slice(0, -' FOUND'.length));
      else if (answer !== 'OK') throw new Error('the malware scan skipped a file');
    }
    if ((code === 1) !== found.size > 0) throw new Error('the malware scan gave an unclear answer');
    return found;
  };
}
