import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModRelease } from '../../../shared/mods';

/** Builds a real 7z or zip in memory with the same 7-Zip the app extracts with. Test data only. */
export async function makeArchive(files: Record<string, string | Buffer>, format: '7z' | 'zip'): Promise<Buffer> {
  const modulePath = createRequire(import.meta.url).resolve('7z-wasm');
  const { default: SevenZip } = await import(/* @vite-ignore */ pathToFileURL(modulePath).href);
  const z = await SevenZip({ wasmBinary: readFileSync(`${dirname(modulePath)}/7zz.wasm`), print: () => {}, printErr: () => {} });
  z.FS.mkdir('/in');
  for (const [path, bytes] of Object.entries(files)) {
    let dir = '/in';
    for (const part of path.split('/').slice(0, -1)) {
      dir += `/${part}`;
      try {
        z.FS.mkdir(dir);
      } catch {
        /* already there */
      }
    }
    z.FS.writeFile(`/in/${path}`, typeof bytes === 'string' ? bytes : new Uint8Array(bytes));
  }
  z.FS.chdir('/in');
  const tops = [...new Set(Object.keys(files).map((p) => p.split('/')[0]))];
  if (z.callMain(['a', `-t${format}`, `/out.${format}`, ...tops]) !== 0) throw new Error('Cannot build the test archive');
  return Buffer.from(z.FS.readFile(`/out.${format}`));
}
/** The release pinned to exactly these archive bytes. */
export function pinned(release: ModRelease, bytes: Buffer): ModRelease {
  return {
    ...release,
    archive: { format: release.archive.format, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
  };
}
