import { inflateRawSync } from 'node:zlib';

/** A deliberately MINIMAL, strict ZIP reader.
 *
 *  Why not a library: this is the one place in Loadkit that opens an archive it did not create,
 *  and the popular Node zip packages have a long history of zip-slip CVEs precisely here. A
 *  dependency would also be invisible to this repo's verify gate, which does not run
 *  `pnpm audit`. Roughly 150 lines of parser we control beats inheriting someone else's
 *  permissiveness at the exact boundary where permissiveness is the vulnerability.
 *
 *  The posture is REFUSE, not sanitise. Anything unusual — encryption, zip64, an unknown
 *  compression method, a symlink, an absolute or traversing name — is rejected outright rather
 *  than cleaned up and accepted. A patch archive for a game has no legitimate need for any of
 *  them, and "we fixed up your suspicious entry" is how sanitising parsers get bypassed.
 *
 *  Entry metadata is read from the CENTRAL DIRECTORY, never the local file headers. The central
 *  directory is the authoritative index; local headers can disagree with it, and trusting them
 *  is a known way to smuggle an entry past a validator that only checked one of the two. */

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const EOCD_MIN = 22;
/** ZIP allows a trailing comment up to 64 KiB, so the EOCD is not necessarily the last 22 bytes. */
const MAX_COMMENT = 0xffff;

const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

const FLAG_ENCRYPTED = 0x0001;
/** Strong encryption. Refused for the same reason as bit 0. */
const FLAG_STRONG_ENCRYPTION = 0x0040;

const UNIX_IFMT = 0xf000;
const UNIX_IFLNK = 0xa000;

/** Sentinel meaning "the real value lives in a zip64 extra field". We refuse rather than
 *  implement zip64: a game patch that needs 4 GB entries or 65 535+ files is not a case this
 *  feature is for, and a half-implemented zip64 path is worse than none. */
const ZIP64_SENTINEL_32 = 0xffffffff;
const ZIP64_SENTINEL_16 = 0xffff;

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  /** Guards the classic zip bomb: a few KB inflating to gigabytes. Applied per entry, and only
   *  above a floor, because small files legitimately compress at absurd ratios (a 10-byte file
   *  of zeroes is not an attack). */
  maxCompressionRatio: number;
  ratioFloorBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  // Generous next to the real workload: MarkerPatch 2.6.0 is 61 files / 5,078,032 bytes
  // uncompressed. These are a backstop against absurdity, not a tuning knob.
  maxEntries: 2000,
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxCompressionRatio: 200,
  ratioFloorBytes: 64 * 1024,
};

export interface ZipEntry {
  /** The name exactly as stored. Validation happens in archive.ts against the destination — this
   *  module only guarantees the name is not absolute, does not traverse, and is not a symlink. */
  name: string;
  uncompressedSize: number;
  isDirectory: boolean;
  data: Buffer;
}

export class ZipRefused extends Error {}

function refuse(reason: string): never {
  throw new ZipRefused(reason);
}

/** Scan backwards for the End of Central Directory record. Backwards because a trailing comment
 *  can push it away from the end, and forwards-scanning for the signature would find a byte
 *  sequence inside compressed data long before the real record. */
function findEocd(buf: Buffer): number {
  const start = Math.max(0, buf.length - EOCD_MIN - MAX_COMMENT);
  for (let i = buf.length - EOCD_MIN; i >= start; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  refuse('not a zip archive (no end-of-central-directory record)');
}

function isTraversing(name: string): boolean {
  // Backslashes are normalised first: a Windows-style "..\\..\\x" is the same attack, and a
  // check that only looked for forward slashes would wave it through.
  const normalised = name.replace(/\\/g, '/');
  if (normalised.startsWith('/')) return true;
  // A drive letter or UNC path is absolute on Windows even without a leading slash.
  if (/^[a-zA-Z]:/.test(normalised) || normalised.startsWith('//')) return true;
  return normalised.split('/').some((seg) => seg === '..');
}

/** Parse and fully decompress a zip from an in-memory buffer.
 *
 *  Everything is validated across the WHOLE archive before any entry is decompressed, so a
 *  refusal costs no work and — more importantly — a caller cannot end up having written some
 *  entries from an archive that turns out to be malicious three entries later. */
export function readZip(buf: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipEntry[] {
  if (buf.length < EOCD_MIN) refuse('not a zip archive (too short)');

  const eocd = findEocd(buf);
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  if (entryCount === ZIP64_SENTINEL_16 || cdSize === ZIP64_SENTINEL_32 || cdOffset === ZIP64_SENTINEL_32) {
    refuse('zip64 archives are not supported');
  }
  if (entryCount > limits.maxEntries) {
    refuse(`archive has ${entryCount} entries, more than the ${limits.maxEntries} allowed`);
  }
  if (cdOffset + cdSize > buf.length) refuse('central directory extends past the end of the archive');

  // ── pass 1: read and validate every central-directory record ──────────────────────────────
  interface Header {
    name: string; method: number; compSize: number; uncompSize: number; localOffset: number;
    isDirectory: boolean;
  }
  const headers: Header[] = [];
  let total = 0;
  let p = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CD_SIG) {
      refuse('malformed central directory');
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const externalAttrs = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');

    if (flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) refuse(`entry "${name}" is encrypted`);
    if (compSize === ZIP64_SENTINEL_32 || uncompSize === ZIP64_SENTINEL_32 || localOffset === ZIP64_SENTINEL_32) {
      refuse(`entry "${name}" needs zip64, which is not supported`);
    }
    if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
      refuse(`entry "${name}" uses unsupported compression method ${method}`);
    }
    if (name.length === 0) refuse('entry with an empty name');
    // A NUL in a name truncates it for some consumers — a classic way to make a validator and a
    // filesystem disagree about what is being written.
    if (name.includes('\0')) refuse('entry name contains a NUL byte');
    if (isTraversing(name)) refuse(`entry "${name}" escapes the extraction directory`);

    // Symlinks are refused outright. A symlink pointing outside the destination defeats a path
    // check that only inspected entry NAMES — the name is innocent, the target is not.
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    if ((unixMode & UNIX_IFMT) === UNIX_IFLNK) refuse(`entry "${name}" is a symbolic link`);

    const isDirectory = name.endsWith('/');
    if (!isDirectory) {
      if (uncompSize > limits.maxEntryBytes) {
        refuse(`entry "${name}" is ${uncompSize} bytes, over the per-entry limit`);
      }
      if (
        uncompSize > limits.ratioFloorBytes &&
        compSize > 0 &&
        uncompSize / compSize > limits.maxCompressionRatio
      ) {
        refuse(`entry "${name}" has an implausible compression ratio (possible zip bomb)`);
      }
      total += uncompSize;
      if (total > limits.maxTotalBytes) refuse('archive expands to more than the allowed total size');
    }

    headers.push({ name, method, compSize, uncompSize, localOffset, isDirectory });
    p += 46 + nameLen + extraLen + commentLen;
  }

  // ── pass 2: decompress, now that the whole archive has been accepted ──────────────────────
  const out: ZipEntry[] = [];
  for (const h of headers) {
    if (h.isDirectory) {
      out.push({ name: h.name, uncompressedSize: 0, isDirectory: true, data: Buffer.alloc(0) });
      continue;
    }
    const lfh = h.localOffset;
    if (lfh + 30 > buf.length || buf.readUInt32LE(lfh) !== LFH_SIG) {
      refuse(`entry "${h.name}" has a malformed local header`);
    }
    // Only the two length fields are read from the local header, and only to locate the data —
    // every value that MATTERS (name, sizes, method) came from the central directory above.
    const lfhNameLen = buf.readUInt16LE(lfh + 26);
    const lfhExtraLen = buf.readUInt16LE(lfh + 28);
    const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + h.compSize;
    if (dataEnd > buf.length) refuse(`entry "${h.name}" extends past the end of the archive`);

    const raw = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (h.method === METHOD_STORED) {
      data = Buffer.from(raw);
    } else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: limits.maxEntryBytes });
      } catch {
        refuse(`entry "${h.name}" could not be decompressed`);
      }
    }
    // The declared size is not trusted: a mismatch means the central directory disagrees with
    // the actual bytes, which is exactly the inconsistency this parser refuses to paper over.
    if (data.length !== h.uncompSize) {
      refuse(`entry "${h.name}" does not match its declared size`);
    }
    out.push({ name: h.name, uncompressedSize: data.length, isDirectory: false, data });
  }
  return out;
}
