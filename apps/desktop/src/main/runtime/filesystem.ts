import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
/** Refuse symlink ancestors before creating any descendant. */
export async function makeDirectory(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error('Invalid managed folder.');
  try {
    if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error('The managed folder has changed.');
    return;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const parent = dirname(path); if (parent === path) throw new Error('Invalid managed folder.');
  await makeDirectory(parent);
  try { await mkdir(path, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error('The managed folder has changed.');
}
