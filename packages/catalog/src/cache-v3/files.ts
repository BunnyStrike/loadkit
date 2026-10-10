import * as fs from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export class CacheStorageFailureV3 extends Error {
  constructor(readonly reason: "busy" | "initialization" | "state" | "snapshot" | "capacity" | "io", message: string) {
    super(message); this.name = "CacheStorageFailureV3";
  }
}
export const unavailable = (message: string) => new CacheStorageFailureV3("state", message);
export function sameFile(a: fs.Stats, b: fs.Stats): boolean { return a.dev === b.dev && a.ino === b.ino; }
export function isMissing(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }
export function localRoot(input: string): string {
  if (typeof input !== "string" || input.includes("\0") || !isAbsolute(input) ||
      (process.platform === "win32" && !/^[a-zA-Z]:[\\/]/.test(input))) throw unavailable("Local absolute userData directory required");
  const root = fs.realpathSync(input), stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw unavailable("Invalid userData directory");
  if (process.platform !== "win32" && (stat.uid !== process.getuid!() || (stat.mode & 0o022))) throw unavailable("Untrusted userData permissions");
  return root;
}
export class CacheFilesV3 {
  constructor(readonly root: string) {}
  directory(path: string): fs.Stats {
    const rel = relative(this.root, path);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) throw unavailable("Catalog path escaped userData");
    let cursor = this.root;
    const parts = rel ? rel.split(sep) : [];
    const root = fs.lstatSync(cursor);
    if (!root.isDirectory() || root.isSymbolicLink() || (process.platform !== "win32" && (root.uid !== process.getuid!() || (root.mode & 0o022)))) throw unavailable("Changed userData directory or permissions");
    let stat = root;
    for (const part of parts) {
      cursor = join(cursor, part); stat = fs.lstatSync(cursor);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw unavailable("Catalog directory is not a real directory");
      if (process.platform !== "win32" && (stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o700)) throw unavailable("Owner-only catalog directory required");
    }
    return stat;
  }
  file(path: string, max: number): fs.Stats {
    this.directory(dirname(path)); const stat = fs.lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw unavailable("Regular single-link catalog file required");
    if (process.platform !== "win32" && (stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o600)) throw unavailable("Owner-only catalog file required");
    if (!Number.isSafeInteger(stat.size) || stat.size > max) throw new CacheStorageFailureV3("capacity", "Catalog file exceeds byte limit");
    return stat;
  }
  read(path: string, max: number): Uint8Array {
    const before = this.file(path, max);
    const fd = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      if (!sameFile(before, fs.fstatSync(fd))) throw unavailable("Catalog file changed during open");
      const bytes = Buffer.alloc(before.size + 1); let n = 0;
      while (n < bytes.length) { const count = fs.readSync(fd, bytes, n, bytes.length - n, null); if (!count) break; n += count; }
      const after = this.file(path, max), handle = fs.fstatSync(fd);
      if (n !== before.size || handle.size !== n || !sameFile(before, after) || before.mtimeMs !== after.mtimeMs)
        throw unavailable("Catalog file changed during read");
      return new Uint8Array(bytes.subarray(0, n));
    } finally { fs.closeSync(fd); }
  }
  syncDirectory(path: string): void {
    this.directory(path); if (process.platform === "win32") return;
    const fd = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  createDirectory(path: string): void {
    this.directory(dirname(path)); fs.mkdirSync(path, { mode: 0o700 }); this.directory(path); this.syncDirectory(dirname(path));
  }
  ensureParent(path: string): void {
    try { this.createDirectory(path); }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error; this.directory(path); }
  }
  writeExclusive(path: string, bytes: Uint8Array): void {
    this.directory(dirname(path));
    const fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      let n = 0; while (n < bytes.length) { const wrote = fs.writeSync(fd, bytes, n, bytes.length - n); if (wrote <= 0) throw unavailable("Short catalog write"); n += wrote; }
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  }
  entries(path: string, max: number): string[] {
    this.directory(path); const dir = fs.opendirSync(path); const names: string[] = [];
    try { for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (names.length >= max) throw new CacheStorageFailureV3("capacity", "Catalog directory entry limit exceeded");
      names.push(entry.name);
    } } finally { dir.closeSync(); }
    return names;
  }
}
