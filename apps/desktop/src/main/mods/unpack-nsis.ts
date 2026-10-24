import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModFile } from '../../shared/mods';

export const NSIS_REFUSAL = "This mod's installer didn't unpack as expected.";
export type NsisVerification = { ok: true } | { ok: false; reason: typeof NSIS_REFUSAL };
const refused: NsisVerification = { ok: false, reason: NSIS_REFUSAL };

/** Every regular file under `root`, as forward-slash paths. Links and anything else that is not a plain
 *  file or folder end the walk with `null`, as does more than `limit` files. */
async function listFiles(root: string, limit: number): Promise<string[] | null> {
  const found: string[] = [];
  const pending = [''];
  while (pending.length) {
    const relative = pending.pop()!;
    for (const name of await readdir(join(root, relative))) {
      const path = relative ? `${relative}/${name}` : name;
      const st = await lstat(join(root, path));
      if (st.isSymbolicLink()) return null;
      if (st.isDirectory()) pending.push(path);
      else if (st.isFile()) {
        if (found.push(path) > limit) return null;
      } else return null;
    }
  }
  return found;
}

/**
 * A Windows installer is never run. Its payload is read with the archive extractor into `extractedRoot` and
 * accepted only if it is exactly the file list the signed catalog gives for it: the same paths, sizes and
 * SHA-256 hashes, nothing missing and nothing extra. The extractor ignores the installer's script, so this
 * list is what stands in for it. Nothing is written to the game folder before this passes.
 */
export async function verifyNsisExtraction(
  extractedRoot: string,
  expected: readonly ModFile[],
  limits?: { maxFiles: number; maxBytes: number },
): Promise<NsisVerification> {
  try {
    if (!expected.length) return refused;
    if (limits && (expected.length > limits.maxFiles || expected.reduce((sum, f) => sum + f.size, 0) > limits.maxBytes))
      return refused;
    const want = new Map(expected.map((f) => [f.path, f]));
    if (want.size !== expected.length) return refused;
    const found = await listFiles(extractedRoot, expected.length);
    if (!found || found.length !== want.size || found.some((path) => !want.has(path))) return refused;
    for (const path of found) {
      const file = want.get(path)!;
      const bytes = await readFile(join(extractedRoot, path));
      if (bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256) return refused;
    }
    return { ok: true };
  } catch {
    return refused;
  }
}
