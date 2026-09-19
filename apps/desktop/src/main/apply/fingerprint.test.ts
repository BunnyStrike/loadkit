import { expect, it } from 'vitest';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fingerprintExecutable, isNativeBinary } from './fingerprint';
it('fingerprints local bytes and refuses symlink escapes', async () => {
 const root = await mkdtemp(join(tmpdir(), 'loadkit-profile-'));
 try {
  const bytes = Buffer.alloc(32); bytes.writeUInt32LE(0xfeedfacf); bytes.writeUInt32LE(0x100000c, 4);
  await writeFile(join(root, 'game'), bytes);
  expect(await fingerprintExecutable(root, 'game', 'darwin', 'arm64')).toEqual({ sha256: createHash('sha256').update(bytes).digest('hex'), native: true });
  await symlink('/etc/hosts', join(root, 'escape'));
  expect(await fingerprintExecutable(root, 'escape')).toBeNull();
 } finally { await rm(root, { recursive: true, force: true }); }
});
it('does not assume that a Windows executable or translated Mac binary is native to Apple Silicon', () => {
 const bytes = Buffer.alloc(64); bytes.writeUInt32LE(0xfeedfacf); bytes.writeUInt32LE(0x1000007, 4);
 expect(isNativeBinary(bytes, 'darwin', 'arm64')).toBe(false);
 expect(isNativeBinary(bytes, 'darwin', 'x64')).toBe(true);
 expect(isNativeBinary(Buffer.from('MZ'), 'darwin', 'arm64')).toBe(false);
});
