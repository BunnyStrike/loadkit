import { describe, it, expect } from 'vitest';
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKeyStore, findWritableDirs, fixPermissionsCommand, listExistingKeys, parsePublicKey, type KeyFs } from './keys';

const str = (b: Buffer | string): Buffer => {
  const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length);
  return Buffer.concat([len, buf]);
};
const mpint = (b: Buffer): Buffer => str(b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const b64url = (s: string): Buffer => Buffer.from(s, 'base64url');

function ed25519Line(comment = 'me@laptop'): { line: string; blob: Buffer } {
  const pub = generateKeyPairSync('ed25519').publicKey;
  const raw = b64url(pub.export({ format: 'jwk' }).x as string);
  const blob = Buffer.concat([str('ssh-ed25519'), str(raw)]);
  return { line: `ssh-ed25519 ${blob.toString('base64')}${comment ? ` ${comment}` : ''}`, blob };
}
function rsaLine(bits: number): string {
  const pub: KeyObject = generateKeyPairSync('rsa', { modulusLength: bits }).publicKey;
  const jwk = pub.export({ format: 'jwk' });
  const blob = Buffer.concat([str('ssh-rsa'), mpint(b64url(jwk.e as string)), mpint(b64url(jwk.n as string))]);
  return `ssh-rsa ${blob.toString('base64')} rsa-${bits}`;
}
function ecdsaLine(curve: 'P-256' | 'P-384' | 'P-521', name: string): string {
  const pub = generateKeyPairSync('ec', { namedCurve: curve }).publicKey;
  const jwk = pub.export({ format: 'jwk' });
  const size = { 'P-256': 32, 'P-384': 48, 'P-521': 66 }[curve];
  const pad = (b: Buffer) => Buffer.concat([Buffer.alloc(size - b.length), b]);
  const point = Buffer.concat([Buffer.from([4]), pad(b64url(jwk.x as string)), pad(b64url(jwk.y as string))]);
  const type = `ecdsa-sha2-${name}`;
  return `${type} ${Buffer.concat([str(type), str(name), str(point)]).toString('base64')}`;
}

describe('parsePublicKey', () => {
  it('accepts ed25519 and reports the ssh-keygen style fingerprint', () => {
    const { line, blob } = ed25519Line();
    const p = parsePublicKey(`  ${line}\n`);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const fp = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
    expect(p.key).toEqual({ fingerprint: fp, type: 'ssh-ed25519', comment: 'me@laptop' });
    expect(p.key.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(p.line).toBe(line);
  });
  it('accepts a 4096-bit RSA and ECDSA keys', () => {
    expect(parsePublicKey(rsaLine(4096)).ok).toBe(true);
    expect(parsePublicKey(rsaLine(3072)).ok).toBe(true);
    expect(parsePublicKey(ecdsaLine('P-256', 'nistp256')).ok).toBe(true);
    expect(parsePublicKey(ecdsaLine('P-384', 'nistp384')).ok).toBe(true);
    expect(parsePublicKey(ecdsaLine('P-521', 'nistp521')).ok).toBe(true);
  });
  it('rejects a 2048-bit RSA key', () => {
    const p = parsePublicKey(rsaLine(2048));
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toContain('3072');
  });
  it('rejects an options prefix (command=...)', () => {
    const { line } = ed25519Line();
    for (const prefix of ['command="rm -rf ~" ', 'no-pty ', 'from="*",command="x" ', 'environment="A=b" ']) {
      expect(parsePublicKey(prefix + line).ok).toBe(false);
    }
  });
  it('rejects two keys / extra lines, however the break is spelled', () => {
    const a = ed25519Line().line;
    const b = ed25519Line().line;
    for (const sep of ['\n', '\r\n', '\r', '\u2028', '\u0085', '\n\n']) expect(parsePublicKey(a + sep + b).ok).toBe(false);
    expect(parsePublicKey(`${a}\n# comment`).ok).toBe(false);
  });
  it('rejects a type that does not match the blob', () => {
    const { blob } = ed25519Line();
    expect(parsePublicKey(`ssh-rsa ${blob.toString('base64')}`).ok).toBe(false);
    const ec = ecdsaLine('P-256', 'nistp256').split(' ')[1]!;
    expect(parsePublicKey(`ecdsa-sha2-nistp384 ${ec}`).ok).toBe(false);
  });
  it('rejects junk base64, truncated and padded blobs, unknown types and empty input', () => {
    const { blob } = ed25519Line();
    expect(parsePublicKey('ssh-ed25519 !!!notbase64').ok).toBe(false);
    expect(parsePublicKey('ssh-ed25519').ok).toBe(false);
    expect(parsePublicKey(`ssh-ed25519 ${blob.subarray(0, 20).toString('base64')}`).ok).toBe(false);
    expect(parsePublicKey(`ssh-ed25519 ${Buffer.concat([blob, Buffer.from([1, 2, 3])]).toString('base64')}`).ok).toBe(false);
    expect(parsePublicKey(`ssh-dss ${blob.toString('base64')}`).ok).toBe(false);
    expect(parsePublicKey('').ok).toBe(false);
    expect(parsePublicKey('   \n  ').ok).toBe(false);
    expect(parsePublicKey(undefined as unknown as string).ok).toBe(false);
  });
  it('strips control characters from the comment and caps it at 100', () => {
    const { blob } = ed25519Line();
    const b = blob.toString('base64');
    const p = parsePublicKey(`ssh-ed25519 ${b} a\u0000b\u001b[31mc\u007fd ${'x'.repeat(200)}`);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.key.comment.length).toBeLessThanOrEqual(100);
    expect(p.key.comment).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(p.line.includes('\n')).toBe(false);
  });
});

function memFs(): { fs: KeyFs; files: Map<string, string>; modes: Map<string, number> } {
  const files = new Map<string, string>();
  const modes = new Map<string, number>();
  const fs: KeyFs = {
    readFileSync: p => { const v = files.get(p); if (v === undefined) throw new Error('ENOENT'); return v; },
    writeFileSync: (p, d, o) => { files.set(p, d); modes.set(p, o?.mode ?? 0o644); },
    mkdirSync: () => undefined, chmodSync: (p, m) => { modes.set(p, m); },
    renameSync: (a, b) => { files.set(b, files.get(a)!); modes.set(b, modes.get(a)!); files.delete(a); modes.delete(a); },
    rmSync: p => { files.delete(p); },
    statSync: () => ({ mode: 0o40755 }),
  };
  return { fs, files, modes };
}

describe('parsePublicKey: key material', () => {
  const rsaBlob = (e: Buffer, n: Buffer) => `ssh-rsa ${Buffer.concat([str('ssh-rsa'), str(e), str(n)]).toString('base64')}`;
  const bigN = (): Buffer => Buffer.concat([Buffer.from([0, 0xc5]), Buffer.alloc(383, 0x55)]); // 3072-bit, positive mpint
  it('accepts a sane RSA blob and rejects an even or tiny exponent', () => {
    expect(parsePublicKey(rsaBlob(Buffer.from([1, 0, 1]), bigN())).ok).toBe(true);
    expect(parsePublicKey(rsaBlob(Buffer.from([4]), bigN())).ok).toBe(false);
    expect(parsePublicKey(rsaBlob(Buffer.from([1]), bigN())).ok).toBe(false);
    expect(parsePublicKey(rsaBlob(Buffer.from([]), bigN())).ok).toBe(false);
  });
  it('rejects a negative modulus (sign bit set without a leading zero) and an even modulus', () => {
    const neg = Buffer.alloc(384, 0xff);
    expect(parsePublicKey(rsaBlob(Buffer.from([1, 0, 1]), neg)).ok).toBe(false);
    const even = bigN(); even[384] = 0x54;
    expect(parsePublicKey(rsaBlob(Buffer.from([1, 0, 1]), even)).ok).toBe(false);
  });
  it('rejects an ECDSA point that is not on the curve', () => {
    const point = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]);
    const line = `ecdsa-sha2-nistp256 ${Buffer.concat([str('ecdsa-sha2-nistp256'), str('nistp256'), str(point)]).toString('base64')}`;
    expect(parsePublicKey(line).ok).toBe(false);
  });
  it('cuts the comment by code point, never splitting a surrogate pair', () => {
    const { blob } = ed25519Line();
    const p = parsePublicKey(`ssh-ed25519 ${blob.toString('base64')} ${'😀'.repeat(150)}`);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(Array.from(p.key.comment)).toHaveLength(100);
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    expect(lone.test(p.key.comment)).toBe(false);
    expect(lone.test(p.line)).toBe(false);
  });
});

describe('key store', () => {
  it('writes 0600 in a 0700 dir (real fs), dedupes, and removes', () => {
    const root = mkdtempSync(join(tmpdir(), 'loadkit-keys-'));
    try {
      const path = join(root, 'ssh', 'authorized_keys');
      const real: KeyFs = { readFileSync, writeFileSync, mkdirSync, chmodSync, renameSync, rmSync, statSync };
      const store = createKeyStore(path, real);
      const a = ed25519Line('a').line;
      const b = ed25519Line('b').line;
      const ka = store.add(a);
      store.add(a);
      store.add(b);
      expect(store.list()).toHaveLength(2);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, 'ssh')).mode & 0o777).toBe(0o700);
      expect(readFileSync(path, 'utf8').split('\n').filter(Boolean)).toHaveLength(2);
      store.remove(ka.fingerprint);
      expect(store.list().map(k => k.comment)).toEqual(['b']);
      store.remove('SHA256:unknown');
      expect(store.list()).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it('never writes anything but a rebuilt, validated line', () => {
    const { fs, files } = memFs();
    const store = createKeyStore('/d/ssh/authorized_keys', fs);
    const { line } = ed25519Line();
    expect(() => store.add(`command="rm -rf ~" ${line}`)).toThrow();
    expect(() => store.add(`${line}\n${line}`)).toThrow();
    expect(files.has('/d/ssh/authorized_keys')).toBe(false);
    store.add(`${line.split(' ').slice(0, 2).join(' ')} evil\u0000comment`);
    const text = files.get('/d/ssh/authorized_keys')!;
    expect(text.split('\n')).toHaveLength(2);
    expect(text).not.toContain('\u0000');
  });
  it('drops hand-edited garbage and option-prefixed lines on rewrite, and caps the key count', () => {
    const { fs, files } = memFs();
    const { line } = ed25519Line('keep');
    files.set('/d/authorized_keys', `command="x" ${ed25519Line().line}\njunk\n${line}\n`);
    const store = createKeyStore('/d/authorized_keys', fs);
    expect(store.list().map(k => k.comment)).toEqual(['keep']);
    for (let i = 0; i < 25; i++) { try { store.add(ed25519Line(`k${i}`).line); } catch { /* cap */ } }
    expect(store.list()).toHaveLength(20);
  });
  it('reports group/world-writable folders from the key folder up to home, via injected stat', () => {
    const modes: Record<string, number> = {
      '/home/deck/.config/Loadkit/developer/ssh': 0o40700,
      '/home/deck/.config/Loadkit/developer': 0o40775, // group-writable
      '/home/deck/.config/Loadkit': 0o40755,
      '/home/deck/.config': 0o40777, // world-writable
      '/home/deck': 0o40755,
      '/home': 0o40777, // above home: not our concern
    };
    const stat = (p: string) => { if (!(p in modes)) throw new Error('ENOENT'); return { mode: modes[p]! }; };
    expect(findWritableDirs('/home/deck/.config/Loadkit/developer/ssh', '/home/deck', { statSync: stat }))
      .toEqual(['/home/deck/.config/Loadkit/developer', '/home/deck/.config']);
    const { fs } = memFs();
    const store = createKeyStore('/home/deck/.config/Loadkit/developer/ssh/authorized_keys', { ...fs, statSync: stat }, '/home/deck');
    expect(store.unsafeDirs()).toHaveLength(2);
    expect(createKeyStore('/x/authorized_keys', fs).unsafeDirs()).toEqual([]);
    expect(findWritableDirs('/home/deck/missing', '/home/deck', { statSync: stat })).toEqual([]);
  });
  it('builds a safe, quoted fix command', () => {
    expect(fixPermissionsCommand('/home/deck/.config')).toBe('chmod go-w /home/deck/.config');
    expect(fixPermissionsCommand("/home/a b/it's")).toBe(`chmod go-w '/home/a b/it'\\''s'`);
  });
});

describe('listExistingKeys', () => {
  it('lists valid keys from ~/.ssh/authorized_keys and skips option-prefixed lines instead of stripping them', () => {
    const good = ed25519Line('good').line;
    const optioned = ed25519Line('optioned').line;
    const text = `# comment\n${good}\ncommand="x" ${optioned}\n\nnot a key\n${good}\n`;
    const keys = listExistingKeys('/home/deck', { readFileSync: p => { expect(p).toBe('/home/deck/.ssh/authorized_keys'); return text; } });
    expect(keys.map(k => k.comment)).toEqual(['good']);
  });
  it('is empty when the file is missing', () => {
    expect(listExistingKeys('/h', { readFileSync: () => { throw new Error('ENOENT'); } })).toEqual([]);
  });
});
