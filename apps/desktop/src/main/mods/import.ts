import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import type { ModFile, ModRelease } from '../../shared/mods';
export interface ArchiveEntry {
  path: string;
  size: number;
  kind: string;
  encrypted?: boolean;
}
export interface StagedMod {
  token: string;
  release: ModRelease;
  files: ModFile[];
  stagingRoot: string;
  archiveEntryCount?: number;
}
const MAX = 512 * 1024 * 1024;
export function safeModPath(path: string): boolean {
  return (
    typeof path === 'string' &&
    path.length <= 512 &&
    path.startsWith('Hunger/') &&
    !/[\\:\x00-\x1f\x7f]/.test(path) &&
    path
      .split('/')
      .every(
        (p) =>
          p &&
          p !== '.' &&
          p !== '..' &&
          !/[. ]$/.test(p) &&
          !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p),
      )
  );
}
export function validateModEntries(entries: ArchiveEntry[]): ArchiveEntry[] {
  if (!Array.isArray(entries) || entries.length > 2000) throw new Error('Archive entry limit exceeded');
  const seen = new Set<string>();
  let total = 0;
  const files: ArchiveEntry[] = [];
  for (const e of entries) {
    if (!e || !['file', 'directory'].includes(e.kind) || e.encrypted)
      throw new Error('Archive members must be regular files or directories, without encryption');
    if (e.path === 'Hunger' && e.kind === 'directory') continue;
    if (e.path === 'planetphillip.com.readme.txt' && e.kind === 'file') continue;
    if (!safeModPath(e.path)) throw new Error('Unsafe archive path');
    if (!Number.isSafeInteger(e.size) || e.size < 0 || e.size > 256 * 1024 * 1024 || (total += e.size) > MAX)
      throw new Error('Archive size limit exceeded');
    const key = e.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error('Archive path collision');
    seen.add(key);
    if (e.kind === 'file') files.push(e);
  }
  for (const f of files)
    if (entries.some((e) => e.path.toLowerCase().startsWith(f.path.toLowerCase() + '/')))
      throw new Error('Archive file/directory collision');
  if (!files.length) throw new Error('Archive contains no mod files');
  return files;
}
export async function stageModArchive(
  source: string,
  stagingBase: string,
  release: ModRelease,
  signal?: AbortSignal,
  resourceDir?: string,
): Promise<StagedMod> {
  signal?.throwIfAborted();
  await mkdir(stagingBase, { recursive: true, mode: 0o700 });
  const root = await mkdtemp(join(stagingBase, 'import-'));
  let worker: Worker | undefined;
  let inFlight = Promise.resolve();
  let stopped = false;
  try {
    const st = await lstat(source);
    if (
      !st.isFile() ||
      st.isSymbolicLink() ||
      st.size !== release.archive.bytes ||
      st.size > 64 * 1024 * 1024
    )
      throw new Error('Archive size does not match the known release');
    const hash = createHash('sha256');
    let size = 0;
    const copy = join(root, 'source.7z');
    await pipeline(
      createReadStream(source),
      new Transform({
        transform(chunk: Buffer, _encoding, cb) {
          size += chunk.length;
          if (size > release.archive.bytes) {
            cb(new Error('Archive changed while copying'));
            return;
          }
          hash.update(chunk);
          cb(null, chunk);
        },
      }),
      createWriteStream(copy, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
    if (size !== release.archive.bytes || hash.digest('hex') !== release.archive.sha256)
      throw new Error('Archive hash does not match the known release');
    signal?.throwIfAborted();
    const require = createRequire(import.meta.url);
    const modulePath = resourceDir ? join(resourceDir, '7zz.umd.js') : require.resolve('7z-wasm');
    worker = new Worker(
      resourceDir
        ? join(resourceDir, 'sevenzip-worker.mjs')
        : new URL('./sevenzip-worker.mjs', import.meta.url),
      {
        workerData: {
          bytes: await readFile(copy),
          modulePath,
          wasmPath: join(dirname(modulePath), '7zz.wasm'),
        },
      },
    );
    const files: ModFile[] = [];
    let archiveEntryCount = 0;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('Archive extraction timed out')), 60000);
      const abort = () => fail(new Error('Archive import canceled'));
      signal?.addEventListener('abort', abort, { once: true });
      let expected: ArchiveEntry[] | undefined;
      const fail = (error: unknown) => {
        stopped = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(error);
      };
      worker!.on('error', fail);
      worker!.on('exit', (code) => {
        if (code !== 0 || !expected || files.length !== expected.length)
          fail(new Error('Archive worker stopped before completion'));
      });
      worker!.on('message', (msg) => {
        inFlight = inFlight.then(async () => {
          if (stopped) return;
          try {
            if (msg.error) throw new Error(msg.error);
            if (msg.entries) {
              if (expected) throw new Error('Duplicate archive listing');
              expected = validateModEntries(msg.entries);
              archiveEntryCount = msg.entries.length;
              worker!.postMessage({ type: 'extract', paths: expected.map((e) => e.path) });
            } else if (msg.path) {
              const entry = expected?.[files.length];
              const bytes = Buffer.from(msg.bytes);
              if (!entry || entry.path !== msg.path || entry.size !== bytes.length)
                throw new Error('Extracted archive does not match listing');
              await mkdir(dirname(join(root, entry.path)), { recursive: true, mode: 0o700 });
              await writeFile(join(root, entry.path), bytes, { flag: 'wx', mode: 0o600 });
              files.push({
                path: entry.path,
                size: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex'),
              });
              if (!stopped) worker!.postMessage({ type: 'next' });
            } else if (msg.done) {
              if (!expected || files.length !== expected.length)
                throw new Error('Incomplete archive extraction');
              clearTimeout(timer);
              signal?.removeEventListener('abort', abort);
              resolve();
            }
          } catch (error) {
            fail(error);
          }
        });
      });
      // Cancellation may arrive while the verified archive is read into memory,
      // before this listener exists. An AbortSignal does not replay that event.
      if (signal?.aborted) abort();
    });
    await worker.terminate();
    worker = undefined;
    await rm(copy);
    return { token: randomUUID(), release, files, stagingRoot: root, archiveEntryCount };
  } catch (error) {
    stopped = true;
    if (worker) await worker.terminate();
    await inFlight;
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
