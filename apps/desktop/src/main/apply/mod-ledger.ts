import { lstat, mkdir, realpath, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { safeModPath } from '../mods/import';
import { atomicBytes, digest, regularBytes, safeDirectory } from './mod-files';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().refine(safeModPath);
const image = z
  .object({
    sha256: hash,
    size: z
      .number()
      .int()
      .min(0)
      .max(256 * 1024 * 1024),
  })
  .strict();
export type FileImage = z.infer<typeof image> | null;
const receipt = z
  .object({
    schemaVersion: z.literal(1),
    installationId: hash,
    modId: z.literal('they-hunger'),
    releaseId: z.string().min(1).max(200),
    files: z.array(z.object({ path, original: image.nullable(), installed: image }).strict()).max(2000),
    ownedDirectories: z.array(z.string().refine((p) => p === 'Hunger' || safeModPath(p))).max(2000),
  })
  .strict();
export type ModReceipt = z.infer<typeof receipt>;
const intent = z
  .object({
    id: z.string().uuid(),
    prior: receipt.nullable(),
    next: receipt.nullable(),
    changes: z
      .array(z.object({ path, before: image.nullable(), after: image.nullable() }).strict())
      .max(4000),
    directories: z.array(z.string().refine((p) => p === 'Hunger' || safeModPath(p))).max(2000),
  })
  .strict();
export type ModIntent = z.infer<typeof intent>;
const state = z.object({ receipt: receipt.nullable(), intent: intent.nullable() }).strict();
export type ModState = z.infer<typeof state>;
/** A marker survives loss of state.json. Never guess that missing history means no ownership. */
export class ModLedger {
  private base!: string;
  constructor(
    private readonly storage: string,
    readonly installationId: string,
  ) {
    hash.parse(installationId);
  }
  get directory(): string {
    return join(this.base || this.storage, this.installationId, 'they-hunger');
  }
  get statePath(): string {
    return join(this.directory, 'state.json');
  }
  blobPath(sha256: string): string {
    return join(this.directory, 'blobs', hash.parse(sha256));
  }
  private async init(): Promise<void> {
    await mkdir(this.storage, { recursive: true, mode: 0o700 });
    this.base = await realpath(this.storage);
    await safeDirectory(join(this.directory, 'blobs'));
  }
  async read(): Promise<ModState> {
    await this.init();
    let parsed: ModState;
    try {
      parsed = state.parse(JSON.parse((await regularBytes(this.statePath, 4 * 1024 * 1024)).toString()));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('Mod history is unreadable; recovery is needed', { cause: e });
      try {
        await lstat(join(this.directory, 'initialized'));
      } catch (markerError) {
        if ((markerError as NodeJS.ErrnoException).code === 'ENOENT') return { receipt: null, intent: null };
        throw markerError;
      }
      throw new Error('Mod history is missing; recovery is needed');
    }
    for (const r of [parsed.receipt, parsed.intent?.prior, parsed.intent?.next]) {
      if (!r) continue;
      if (
        r.installationId !== this.installationId ||
        new Set(r.files.map((f) => f.path.toLowerCase())).size !== r.files.length
      )
        throw new Error('Invalid mod ownership history');
      for (const f of r.files) {
        if (f.original) await this.bytes(f.original);
        await this.bytes(f.installed);
      }
    }
    if (
      parsed.intent &&
      new Set(parsed.intent.changes.map((c) => c.path.normalize('NFC').toLowerCase())).size !==
        parsed.intent.changes.length
    )
      throw new Error('Duplicate mod transaction target');
    if (parsed.intent)
      for (const c of parsed.intent.changes) {
        if (c.before) await this.bytes(c.before);
        if (c.after) await this.bytes(c.after);
      }
    return parsed;
  }
  async ensureCapacity(additionalBytes: number): Promise<void> {
    await this.init();
    if (!Number.isSafeInteger(additionalBytes) || additionalBytes < 0 || additionalBytes > 1024 * 1024 * 1024)
      throw new Error('Mod backup size limit exceeded');
    const files = await readdir(join(this.directory, 'blobs'));
    if (files.length > 10000) throw new Error('Mod backup count limit exceeded');
    let retained = 0;
    for (const file of files) {
      hash.parse(file);
      const st = await lstat(this.blobPath(file));
      if (!st.isFile() || st.isSymbolicLink()) throw new Error('Unsafe backup store');
      retained += st.size;
    }
    if (retained + additionalBytes > 2 * 1024 * 1024 * 1024)
      throw new Error('Mod backup storage limit exceeded');
    const disk = await statfs(this.directory);
    if (disk.bavail * disk.bsize < additionalBytes + 16 * 1024 * 1024)
      throw new Error('Not enough space to preserve mod backups');
  }
  async put(bytes: Buffer): Promise<NonNullable<FileImage>> {
    if (bytes.length > 256 * 1024 * 1024) throw new Error('Backup size limit exceeded');
    await this.init();
    const disk = await statfs(this.directory);
    if (disk.bavail * disk.bsize < bytes.length + 8 * 1024 * 1024)
      throw new Error('Not enough space to preserve a mod backup');
    const value = { sha256: digest(bytes), size: bytes.length };
    try {
      await lstat(this.blobPath(value.sha256));
      await this.bytes(value);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      await atomicBytes(this.blobPath(value.sha256), bytes);
    }
    return value;
  }
  async bytes(value: NonNullable<FileImage>): Promise<Buffer> {
    const bytes = await regularBytes(this.blobPath(value.sha256));
    if (bytes.length !== value.size || digest(bytes) !== value.sha256)
      throw new Error('Mod backup verification failed');
    return bytes;
  }
  async save(value: ModState): Promise<void> {
    await this.init();
    state.parse(value);
    await atomicBytes(join(this.directory, 'initialized'), Buffer.from('1\n'));
    await atomicBytes(this.statePath, Buffer.from(JSON.stringify(value)));
  }
}
