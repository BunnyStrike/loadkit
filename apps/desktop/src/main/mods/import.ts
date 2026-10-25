import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import { MAX_MOD_ARCHIVE_BYTES } from '@rig/catalog/mods-format';
import type { ModFile, ModRelease } from '../../shared/mods';
import { NSIS_REFUSAL, verifyNsisExtraction } from './unpack-nsis';
export interface ArchiveEntry {
  path: string;
  size: number;
  kind: string;
  encrypted?: boolean;
  /** Where the member is written, relative to the staging folder, when that differs from its name in the archive. */
  target?: string;
}
export interface StagedMod {
  token: string;
  release: ModRelease;
  files: ModFile[];
  stagingRoot: string;
  archiveEntryCount?: number;
}
/** The ledger's own bounds: a receipt tracks at most this many files and a file may be at most this large. */
export const MAX_MOD_FILES = 2000;
export const MAX_MOD_FILE_BYTES = 256 * 1024 * 1024;
/** A relative path with no link, device-name, drive or traversal tricks. With `folder`, it must also be inside it. */
export function safeModPath(path: string, folder?: string): boolean {
  return (
    typeof path === 'string' &&
    path.length <= 512 &&
    (folder === undefined || path.startsWith(`${folder}/`)) &&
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
type EntryRules = Pick<ModRelease, 'root' | 'ignore' | 'maxFiles' | 'maxBytes'>;
/** An `ignore` entry names a file, or a folder when it ends in `/`. It is read against the mod folder and
 *  against the archive's top level, so a distributor's readme beside the mod folder can be named too. */
function ignored(path: string, folder: string, ignore: readonly string[]): boolean {
  const rules = ignore.map((r) => r.normalize('NFC').toLowerCase());
  const candidates = [path, path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : null]
    .filter((c): c is string => c !== null)
    .map((c) => c.normalize('NFC').toLowerCase());
  return rules.some((r) => candidates.some((c) => (r.endsWith('/') ? c.startsWith(r) : c === r)));
}
export function validateModEntries(entries: ArchiveEntry[], rules: EntryRules): ArchiveEntry[] {
  const maxFiles = Math.min(rules.maxFiles, MAX_MOD_FILES);
  if (!Array.isArray(entries) || entries.length > maxFiles) throw new Error('Archive entry limit exceeded');
  const seen = new Set<string>();
  let total = 0;
  const files: ArchiveEntry[] = [];
  for (const e of entries) {
    if (!e || !['file', 'directory'].includes(e.kind) || e.encrypted)
      throw new Error('Archive members must be regular files or directories, without encryption');
    if (e.path === rules.root && e.kind === 'directory') continue;
    if (ignored(e.path, rules.root, rules.ignore)) continue;
    if (!safeModPath(e.path, rules.root)) throw new Error('Unsafe archive path');
    if (!Number.isSafeInteger(e.size) || e.size < 0 || e.size > MAX_MOD_FILE_BYTES || (total += e.size) > rules.maxBytes)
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
/** How long the extractor may take. The floor is for small archives; large ones get a second per 2 MiB. */
const extractionTimeout = (bytes: number) => 60000 + Math.floor(bytes / (2 * 1024 * 1024)) * 1000;
/** NSIS installers carry their own bookkeeping next to the payload; 7-Zip names the payload from `$INSTDIR`. */
function nsisPayload(entries: ArchiveEntry[], rules: EntryRules): ArchiveEntry[] {
  const maxFiles = Math.min(rules.maxFiles, MAX_MOD_FILES);
  if (!Array.isArray(entries) || entries.length > maxFiles + 64) throw new Error(NSIS_REFUSAL);
  const seen = new Set<string>();
  const files: ArchiveEntry[] = [];
  let total = 0;
  for (const e of entries) {
    if (!e || !['file', 'directory'].includes(e.kind) || e.encrypted) throw new Error(NSIS_REFUSAL);
    if (e.kind === 'directory' || e.path === '[NSIS].nsi' || e.path.startsWith('$PLUGINSDIR/')) continue;
    const target = e.path.startsWith('$INSTDIR/') ? e.path.slice('$INSTDIR/'.length) : e.path;
    if (!safeModPath(target) || !Number.isSafeInteger(e.size) || e.size < 0 || e.size > MAX_MOD_FILE_BYTES || (total += e.size) > rules.maxBytes)
      throw new Error(NSIS_REFUSAL);
    const key = target.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error(NSIS_REFUSAL);
    seen.add(key);
    files.push({ ...e, target });
  }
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
  let installerRoot: string | undefined;
  let worker: Worker | undefined;
  let inFlight = Promise.resolve();
  let stopped = false;
  /** Lists `bytes` in the 7-Zip worker, asks `select` which members to take, and writes those under `destination`. */
  async function extract(
    bytes: Buffer,
    select: (entries: ArchiveEntry[]) => ArchiveEntry[],
    destination: string,
  ): Promise<{ files: ModFile[]; entryCount: number }> {
    const require = createRequire(import.meta.url);
    const modulePath = resourceDir ? join(resourceDir, '7zz.umd.js') : require.resolve('7z-wasm');
    worker = new Worker(
      resourceDir
        ? join(resourceDir, 'sevenzip-worker.mjs')
        : new URL('./sevenzip-worker.mjs', import.meta.url),
      {
        workerData: {
          bytes,
          modulePath,
          wasmPath: join(dirname(modulePath), '7zz.wasm'),
        },
      },
    );
    const files: ModFile[] = [];
    let entryCount = 0;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => fail(new Error('Archive extraction timed out')), extractionTimeout(release.archive.bytes));
      const abort = () => fail(new Error('Archive import canceled'));
      signal?.addEventListener('abort', abort, { once: true });
      let expected: ArchiveEntry[] | undefined;
      const fail = (error: unknown) => {
        stopped = true;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(error);
      };
      worker!.on('error', fail);
      worker!.on('exit', (code) => {
        if (settled) return;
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
              expected = select(msg.entries);
              entryCount = msg.entries.length;
              worker!.postMessage({ type: 'extract', paths: expected.map((e) => e.path) });
            } else if (msg.path) {
              const entry = expected?.[files.length];
              const content = Buffer.from(msg.bytes);
              if (!entry || entry.path !== msg.path || entry.size !== content.length)
                throw new Error('Extracted archive does not match listing');
              const target = entry.target ?? entry.path;
              await mkdir(dirname(join(destination, target)), { recursive: true, mode: 0o700 });
              await writeFile(join(destination, target), content, { flag: 'wx', mode: 0o600 });
              files.push({
                path: target,
                size: content.length,
                sha256: createHash('sha256').update(content).digest('hex'),
              });
              if (!stopped) worker!.postMessage({ type: 'next' });
            } else if (msg.done) {
              if (!expected || files.length !== expected.length)
                throw new Error('Incomplete archive extraction');
              settled = true;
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
    return { files, entryCount };
  }
  try {
    const st = await lstat(source);
    if (
      !st.isFile() ||
      st.isSymbolicLink() ||
      st.size !== release.archive.bytes ||
      st.size > MAX_MOD_ARCHIVE_BYTES
    )
      throw new Error('Archive size does not match the known release');
    const hash = createHash('sha256');
    let size = 0;
    const copy = join(root, `source.${release.archive.format}`);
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
    const archive = await readFile(copy);
    if (release.unpack.kind === 'nsis') {
      // The download holds a Windows installer. Loadkit never runs it: it reads the installer's payload
      // and installs only if that payload is exactly the files the signed catalog lists.
      const { installer, files: listed } = release.unpack;
      installerRoot = await mkdtemp(join(stagingBase, 'installer-'));
      await extract(
        archive,
        (entries) => {
          const found = entries.find((e) => e.path === installer && e.kind === 'file' && !e.encrypted);
          if (!found || found.size > MAX_MOD_ARCHIVE_BYTES) throw new Error(NSIS_REFUSAL);
          return [found];
        },
        installerRoot,
      );
      await rm(copy);
      const { entryCount } = await extract(await readFile(join(installerRoot, installer)), (entries) => nsisPayload(entries, release), root);
      const verified = await verifyNsisExtraction(root, listed, {
        maxFiles: Math.min(release.maxFiles, MAX_MOD_FILES),
        maxBytes: release.maxBytes,
      });
      if (!verified.ok) throw new Error(verified.reason);
      await rm(installerRoot, { recursive: true, force: true });
      installerRoot = undefined;
      return { token: randomUUID(), release, files: listed.map((f) => ({ ...f })), stagingRoot: root, archiveEntryCount: entryCount };
    }
    const { files, entryCount } = await extract(archive, (entries) => validateModEntries(entries, release), root);
    await rm(copy);
    return { token: randomUUID(), release, files, stagingRoot: root, archiveEntryCount: entryCount };
  } catch (error) {
    stopped = true;
    if (worker) await worker.terminate();
    await inFlight;
    await rm(root, { recursive: true, force: true });
    if (installerRoot) await rm(installerRoot, { recursive: true, force: true });
    throw error;
  }
}
