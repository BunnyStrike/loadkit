import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, parse, resolve, sep } from 'node:path';
export const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export async function safeDirectory(path: string): Promise<void> {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(sep)) {
    if (!part) continue;
    current = join(current, part);
    try {
      await mkdir(current, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const st = await lstat(current);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Unsafe storage directory');
  }
  // macOS /var and /tmp are system aliases; callers canonicalize their storage base first.
  if ((await realpath(absolute)) !== absolute) throw new Error('Storage directory must be canonical');
}
export async function regularBytes(path: string, limit = 256 * 1024 * 1024): Promise<Buffer> {
  const st = await lstat(path);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > limit)
    throw new Error('Unsafe or oversized file');
  const bytes = await readFile(path);
  if (bytes.length > limit) throw new Error('File size limit exceeded');
  return bytes;
}
export async function syncDirectory(path: string): Promise<void> {
  // Windows does not expose a portable directory fsync through Node. File handles still sync.
  if (process.platform === 'win32') return;
  const fd = await open(path, 'r');
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}
export async function atomicBytes(path: string, bytes: Buffer): Promise<void> {
  await safeDirectory(dirname(path));
  const temp = join(dirname(path), `.loadkit-${randomUUID()}.tmp`);
  try {
    const fd = await open(temp, 'wx', 0o600);
    try {
      await fd.writeFile(bytes);
      await fd.sync();
    } finally {
      await fd.close();
    }
    await rename(temp, path);
    await syncDirectory(dirname(path));
    if (digest(await regularBytes(path)) !== digest(bytes))
      throw new Error('Persisted file verification failed');
  } finally {
    await rm(temp, { force: true });
  }
}
