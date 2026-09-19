import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { relative, resolve, isAbsolute, sep } from 'node:path';
import { softFail } from '@novalite/log';

// Only recognize native headers we can prove. Fat Mach-O and translated architectures
// remain unknown; their existence is not evidence that Rosetta/Wine is configured.
export function isNativeBinary(bytes: Buffer, os: NodeJS.Platform, arch: string): boolean {
  if (os === 'darwin' && bytes.length >= 8 && bytes.readUInt32LE(0) === 0xfeedfacf)
    return bytes.readUInt32LE(4) === (arch === 'arm64' ? 0x100000c : arch === 'x64' ? 0x1000007 : -1);
  if (os === 'linux' && bytes.length >= 20 && bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && bytes[4] === 2 && bytes[5] === 1)
    return bytes.readUInt16LE(18) === (arch === 'arm64' ? 183 : arch === 'x64' ? 62 : -1);
  if (os === 'win32' && bytes.length >= 64 && bytes.toString('ascii', 0, 2) === 'MZ') {
    const offset = bytes.readUInt32LE(0x3c);
    if (offset > bytes.length - 6 || bytes.readUInt32LE(offset) !== 0x4550) return false;
    const machine = bytes.readUInt16LE(offset + 4);
    return machine === (arch === 'arm64' ? 0xaa64 : arch === 'x64' ? 0x8664 : -1) || (arch === 'x64' && machine === 0x14c);
  }
  return false;
}
export async function fingerprintExecutable(installDir: string, file: string, os = process.platform, arch: string = process.arch) {
  return softFail('loadkit.recipe.fingerprint', async () => {
    try {
      const root = await realpath(installDir);
      const target = await realpath(resolve(root, file));
      const rel = relative(root, target);
      if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return null;
      const before = await stat(target);
      if (!before.isFile() || before.size > 256 * 1024 * 1024) return null;
      const bytes = await readFile(target);
      const after = await stat(target);
      if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) return null;
      return { sha256: createHash('sha256').update(bytes).digest('hex'), native: isNativeBinary(bytes, os, arch) };
    } catch { throw new Error('The installed executable could not be checked'); }
  }, null);
}
