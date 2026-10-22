import { createHash, createPublicKey } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { DeveloperKey } from '../../shared/types';

/**
 * SSH public key handling for developer mode. The rule that matters: a key is only ever written to
 * `authorized_keys` as a line WE rebuild from validated parts (`<type> <base64> <comment>`), never
 * as the pasted text. That makes an options prefix (`command="..."`), a second line, or control
 * characters in a comment impossible to smuggle in.
 */

export type ParsedKey = { ok: true; key: DeveloperKey; line: string } | { ok: false; reason: string };

const ECDSA_CURVES: Record<string, { curve: string; pointLength: number }> = {
  'ecdsa-sha2-nistp256': { curve: 'nistp256', pointLength: 65 },
  'ecdsa-sha2-nistp384': { curve: 'nistp384', pointLength: 97 },
  'ecdsa-sha2-nistp521': { curve: 'nistp521', pointLength: 133 },
};
const ALLOWED_TYPES: ReadonlySet<string> = new Set(['ssh-ed25519', 'ssh-rsa', ...Object.keys(ECDSA_CURVES)]);
export const MIN_RSA_BITS = 3072;
export const MAX_COMMENT = 100;
export const MAX_KEYS = 20;
export const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;

// Every character that could end a line in some parser.
const LINE_BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/;
// C0, DEL, C1 and the Unicode line/paragraph separators.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const bad = (reason: string): ParsedKey => ({ ok: false, reason });

/** Minimal reader for the SSH wire format (uint32 length-prefixed strings). */
function reader(blob: Buffer) {
  let at = 0;
  return {
    string(): Buffer | null {
      if (at + 4 > blob.length) return null;
      const len = blob.readUInt32BE(at);
      if (len > blob.length - at - 4) return null;
      const out = blob.subarray(at + 4, at + 4 + len);
      at += 4 + len;
      return out;
    },
    done: (): boolean => at === blob.length,
  };
}

function mpintBits(n: Buffer): number {
  let i = 0;
  while (i < n.length && n[i] === 0) i++;
  if (i === n.length) return 0;
  return (n.length - i - 1) * 8 + (32 - Math.clz32(n[i]!));
}

const b64u = (b: Buffer): string => b.toString('base64url');

/** Lets OpenSSL decide whether the key material is a real public key (RSA parameters, EC point on
 *  the curve, ed25519 length). Throws on anything it rejects. */
function importable(jwk: Record<string, string>): boolean {
  try { createPublicKey({ key: jwk as never, format: 'jwk' }); return true; } catch { return false; }
}

/** Validates the type-specific body after the type string. Returns an error text or null. */
function checkBody(type: string, r: ReturnType<typeof reader>): string | null {
  if (type === 'ssh-ed25519') {
    const k = r.string();
    return k && k.length === 32 && r.done() && importable({ kty: 'OKP', crv: 'Ed25519', x: b64u(k) }) ? null : 'That ed25519 key is malformed';
  }
  if (type === 'ssh-rsa') {
    const e = r.string();
    const n = r.string();
    if (!e || !n || !r.done() || n.length === 0 || (n[0]! & 0x80) !== 0) return 'That RSA key is malformed';
    const strip = (b: Buffer): Buffer => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; return b.subarray(i); };
    const eVal = strip(e);
    const nVal = strip(n);
    // The public exponent must be odd and >= 3; the modulus must be odd.
    const eOk = e.length > 0 && (eVal[eVal.length - 1]! & 1) === 1 && (eVal.length > 1 || eVal[0]! >= 3);
    const nOdd = (nVal[nVal.length - 1]! & 1) === 1;
    if ((e[0]! & 0x80) !== 0 || !eOk || !nOdd) return 'That RSA key is malformed';
    const bits = mpintBits(n);
    if (bits < MIN_RSA_BITS) return `RSA keys must be at least ${MIN_RSA_BITS} bits (this one is ${bits}). Use ed25519 instead`;
    return importable({ kty: 'RSA', n: b64u(nVal), e: b64u(eVal) }) ? null : 'That RSA key is malformed';
  }
  const spec = ECDSA_CURVES[type];
  if (!spec) return 'Unsupported key type';
  const curve = r.string();
  const point = r.string();
  if (!curve || !point || !r.done() || curve.toString('latin1') !== spec.curve
    || point.length !== spec.pointLength || point[0] !== 0x04) return 'That ECDSA key is malformed';
  const half = (point.length - 1) / 2;
  const crv = { nistp256: 'P-256', nistp384: 'P-384', nistp521: 'P-521' }[spec.curve]!;
  return importable({ kty: 'EC', crv, x: b64u(point.subarray(1, 1 + half)), y: b64u(point.subarray(1 + half)) }) ? null : 'That ECDSA key is malformed';
}

export function parsePublicKey(text: string): ParsedKey {
  if (typeof text !== 'string') return bad('Paste a public key');
  const lines = text.trim().split(LINE_BREAKS).map(l => l.trim()).filter(l => l !== '');
  if (lines.length === 0) return bad('Paste a public key');
  if (lines.length > 1) return bad('Paste exactly one key, on one line');
  const tokens = lines[0]!.split(/[ \t]+/);
  const type = tokens[0]!;
  if (!ALLOWED_TYPES.has(type)) {
    return bad('That is not a supported public key. Start with ssh-ed25519, ssh-rsa or ecdsa-sha2-nistp256/384/521, with no options in front');
  }
  const b64 = tokens[1];
  if (!b64 || !BASE64.test(b64)) return bad('The key data is not valid base64');
  const blob = Buffer.from(b64, 'base64');
  // Re-encoding must reproduce the input (modulo padding): rejects stray bits and junk.
  if (blob.toString('base64').replace(/=+$/, '') !== b64.replace(/=+$/, '')) return bad('The key data is not valid base64');
  const r = reader(blob);
  const embedded = r.string();
  if (!embedded || embedded.toString('latin1') !== type) return bad('The key type does not match its data');
  const problem = checkBody(type, r);
  if (problem) return bad(problem);
  const comment = Array.from(tokens.slice(2).join(' ').replace(CONTROL, '').trim()).slice(0, MAX_COMMENT).join('').trim();
  const fingerprint = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
  const canonical = Buffer.from(blob).toString('base64'); // padded, canonical
  return { ok: true, key: { fingerprint, type, comment }, line: `${type} ${canonical}${comment ? ` ${comment}` : ''}` };
}

export type KeyFs = {
  readFileSync(p: string, enc: 'utf8'): string;
  writeFileSync(p: string, data: string, opts?: { mode?: number }): void;
  mkdirSync(p: string, opts?: { recursive?: boolean; mode?: number }): unknown;
  chmodSync(p: string, mode: number): void;
  renameSync(from: string, to: string): void;
  rmSync?(p: string, opts?: { force?: boolean }): void;
  statSync(p: string): { mode: number };
};

/** Every valid key in a file as `{ key, line }`; lines that fail validation are skipped (an
 *  option-prefixed line is skipped, never stripped), duplicates by fingerprint collapse. */
export function parseKeyFile(text: string): Array<{ key: DeveloperKey; line: string }> {
  const out: Array<{ key: DeveloperKey; line: string }> = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim();
    if (t === '' || t.startsWith('#')) continue;
    const p = parsePublicKey(t);
    if (p.ok && !seen.has(p.key.fingerprint)) { seen.add(p.key.fingerprint); out.push({ key: p.key, line: p.line }); }
  }
  return out;
}

const readOrEmpty = (fs: Pick<KeyFs, 'readFileSync'>, p: string): string => {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
};

/** Keys already authorised for the person's own logins in `~/.ssh/authorized_keys`. */
export function listExistingKeys(home: string, fs: Pick<KeyFs, 'readFileSync'>): DeveloperKey[] {
  return existingKeyLines(home, fs).map(e => e.key);
}
export function existingKeyLines(home: string, fs: Pick<KeyFs, 'readFileSync'>): Array<{ key: DeveloperKey; line: string }> {
  return parseKeyFile(readOrEmpty(fs, join(home, '.ssh', 'authorized_keys')));
}

/** Directories from the key folder up to `home` (or the root when outside it) that are group- or
 *  world-writable. sshd with StrictModes refuses logins when any of these is, silently from the
 *  person's point of view, so the UI shows the fix. */
export function findWritableDirs(startDir: string, home: string, fs: Pick<KeyFs, 'statSync'>): string[] {
  const out: string[] = [];
  let p = startDir;
  for (let guard = 0; guard < 64; guard++) {
    try { if ((fs.statSync(p).mode & 0o022) !== 0) out.push(p); } catch { /* not created yet or unreadable */ }
    const parent = dirname(p);
    if (p === home || parent === p) break;
    p = parent;
  }
  return out;
}

const shellQuote = (s: string): string => (/^[A-Za-z0-9_./@%+=:,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
export const fixPermissionsCommand = (dir: string): string => `chmod go-w ${shellQuote(dir)}`;

export function createKeyStore(path: string, fs: KeyFs, home?: string) {
  const dir = dirname(path);
  const entries = () => parseKeyFile(readOrEmpty(fs, path));
  const write = (items: Array<{ line: string }>): void => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    // Replace atomically so sshd never reads a half-written file.
    const tmp = `${path}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(tmp, items.map(i => `${i.line}\n`).join(''), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, path);
    } catch (e) {
      try { fs.rmSync?.(tmp, { force: true }); } catch { /* best effort */ }
      throw e;
    }
  };
  return {
    list(): DeveloperKey[] { return entries().map(e => e.key); },
    /** Adds a key from an already-validated line (re-validated here; never trusts the caller). */
    add(line: string): DeveloperKey {
      const p = parsePublicKey(line);
      if (!p.ok) throw new Error(p.reason);
      const current = entries();
      const dup = current.find(e => e.key.fingerprint === p.key.fingerprint);
      if (dup) return dup.key;
      if (current.length >= MAX_KEYS) throw new Error(`At most ${MAX_KEYS} keys. Remove one first`);
      write([...current, { line: p.line }]);
      return p.key;
    },
    remove(fingerprint: string): void {
      const current = entries();
      const next = current.filter(e => e.key.fingerprint !== fingerprint);
      if (next.length !== current.length) write(next);
    },
    /** Group/world-writable directories that would make sshd refuse logins (StrictModes). */
    unsafeDirs(): string[] { return home ? findWritableDirs(dir, home, fs) : []; },
  };
}

export type KeyStore = ReturnType<typeof createKeyStore>;
