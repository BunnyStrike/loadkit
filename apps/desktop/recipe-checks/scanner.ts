// The malware scan in check 4, done by ClamAV on this computer. Nothing is uploaded anywhere.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Resolves to the name of what was found, or null when clean. Throws when the file could not be scanned. */
export type Scan = (path: string) => Promise<string | null>;
export type Run = (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;

/** A background service has a bare PATH, so Homebrew's folders are looked at too. */
const LOCATIONS = ['clamscan', '/opt/homebrew/bin/clamscan', '/usr/local/bin/clamscan', '/usr/bin/clamscan'];
/** Where freshclam keeps signatures: Linux, Homebrew on Apple silicon, Homebrew on Intel. */
const SIGNATURES = ['/var/lib/clamav', '/opt/homebrew/var/lib/clamav', '/usr/local/var/lib/clamav'];
const MAX_SIGNATURE_AGE_DAYS = 14;
const INSTALL = 'Install ClamAV (Mac: brew install clamav, Linux: the clamav package), then run freshclam';

const run: Run = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: 300_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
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
  return async (path) => {
    // Content too big or locked to look inside is reported as a finding, not skipped.
    const { code, stdout } = await exec(scanner, [`--database=${signatures}`, '--no-summary', '--alert-exceeds-max=yes', '--alert-encrypted=yes', '--', path]);
    if (code === 0) return null;
    const found = /: (.+) FOUND\s*$/m.exec(stdout)?.[1];
    if (code === 1 && found) return found;
    throw new Error(`the malware scan did not finish (exit code ${code})`);
  };
}
