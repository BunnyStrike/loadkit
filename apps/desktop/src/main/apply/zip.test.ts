import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { readZip, ZipRefused, DEFAULT_ZIP_LIMITS } from './zip';

/** Builds real ZIP bytes, including deliberately malformed ones. Hand-rolled rather than taken
 *  from a library so a test can construct archives no well-behaved zipper would produce — which
 *  is the entire point of the guards being tested. */
interface BuildEntry {
  name: string;
  data?: Buffer;
  store?: boolean;
  /** Raw external-attributes value; used to forge a symlink entry. */
  externalAttrs?: number;
  flags?: number;
  method?: number;
  /** Override the central directory's declared uncompressed size, to disagree with reality. */
  declaredSize?: number;
}

function buildZip(entries: BuildEntry[], opts: { comment?: Buffer } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const raw = e.data ?? Buffer.alloc(0);
    const store = e.store ?? false;
    const body = store ? raw : deflateRawSync(raw);
    const method = e.method ?? (store ? 0 : 8);
    const flags = e.flags ?? 0;
    const name = Buffer.from(e.name, 'utf8');
    const declared = e.declaredSize ?? raw.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14);
    lfh.writeUInt32LE(body.length, 18);
    lfh.writeUInt32LE(declared, 22);
    lfh.writeUInt16LE(name.length, 26);
    lfh.writeUInt16LE(0, 28);
    locals.push(lfh, name, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(declared, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(e.externalAttrs ?? 0, 38);
    cd.writeUInt32LE(offset, 42);
    centrals.push(cd, name);

    offset += lfh.length + name.length + body.length;
  }

  const localBuf = Buffer.concat(locals);
  const cdBuf = Buffer.concat(centrals);
  const comment = opts.comment ?? Buffer.alloc(0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(localBuf.length, 16);
  eocd.writeUInt16LE(comment.length, 20);
  return Buffer.concat([localBuf, cdBuf, eocd, comment]);
}

const text = (s: string) => Buffer.from(s, 'utf8');

describe('readZip — happy path', () => {
  it('reads a deflated entry back byte-for-byte', () => {
    const zip = buildZip([{ name: 'MarkerPatch.ini', data: text('DisableOnlineFeatures = 1\n') }]);
    const entries = readZip(zip);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe('MarkerPatch.ini');
    expect(entries[0].data.toString('utf8')).toBe('DisableOnlineFeatures = 1\n');
    expect(entries[0].isDirectory).toBe(false);
  });

  it('reads a STORED (uncompressed) entry', () => {
    const zip = buildZip([{ name: 'a.txt', data: text('hello'), store: true }]);
    expect(readZip(zip)[0].data.toString('utf8')).toBe('hello');
  });

  it('marks directory entries and gives them no data', () => {
    const zip = buildZip([{ name: 'achievements/' }, { name: 'achievements/0.png', data: text('png') }]);
    const entries = readZip(zip);
    expect(entries[0].isDirectory).toBe(true);
    expect(entries[1].isDirectory).toBe(false);
  });

  it('handles nested paths and multiple entries in order', () => {
    const zip = buildZip([
      { name: 'dinput8.dll', data: text('MZ') },
      { name: 'achievements/img/0.png', data: text('png0') },
      { name: 'achievements/txt/en.txt', data: text('en') },
    ]);
    expect(readZip(zip).map((e) => e.name)).toEqual([
      'dinput8.dll', 'achievements/img/0.png', 'achievements/txt/en.txt',
    ]);
  });

  // A trailing comment pushes the EOCD away from the end of the file. Scanning forwards for the
  // signature would hit a matching byte sequence inside compressed data first.
  it('finds the EOCD behind a trailing archive comment', () => {
    const zip = buildZip([{ name: 'a.txt', data: text('x') }], { comment: Buffer.alloc(500, 0x41) });
    expect(readZip(zip)[0].name).toBe('a.txt');
  });

  it('reads an empty archive as no entries', () => {
    expect(readZip(buildZip([]))).toEqual([]);
  });
});

describe('readZip — refusals', () => {
  const refuses = (zip: Buffer, match: RegExp) => {
    expect(() => readZip(zip)).toThrow(ZipRefused);
    expect(() => readZip(zip)).toThrow(match);
  };

  it('is not a zip at all', () => {
    refuses(Buffer.from('not a zip file at all, just text'), /not a zip archive/);
    refuses(Buffer.alloc(4), /too short/);
  });

  // ── ZIP-SLIP, in every shape ──────────────────────────────────────────────────────────────
  it('refuses a traversing entry name', () => {
    refuses(buildZip([{ name: '../../../etc/passwd', data: text('x') }]), /escapes the extraction directory/);
  });

  it('refuses traversal buried mid-path', () => {
    refuses(buildZip([{ name: 'a/b/../../../../x', data: text('x') }]), /escapes the extraction directory/);
  });

  // The same attack with Windows separators. A check that only split on '/' would accept this.
  it('refuses backslash traversal', () => {
    refuses(buildZip([{ name: '..\\..\\windows\\system32\\x', data: text('x') }]), /escapes/);
  });

  it('refuses an absolute posix path', () => {
    refuses(buildZip([{ name: '/etc/passwd', data: text('x') }]), /escapes/);
  });

  it('refuses a Windows drive-letter path', () => {
    refuses(buildZip([{ name: 'C:/windows/x', data: text('x') }]), /escapes/);
  });

  it('refuses a UNC path', () => {
    refuses(buildZip([{ name: '//server/share/x', data: text('x') }]), /escapes/);
  });

  // ── SYMLINKS ──────────────────────────────────────────────────────────────────────────────
  // The name is innocent; the target is not. A path check that only inspected names lets this
  // through, and the extracted link then redirects a later write outside the destination.
  it('refuses a symlink entry', () => {
    const attrs = (0xa1ff << 16) >>> 0; // S_IFLNK | 0777
    refuses(buildZip([{ name: 'link', data: text('/etc/passwd'), externalAttrs: attrs }]), /symbolic link/);
  });

  it('accepts a regular file with ordinary unix permissions', () => {
    const attrs = (0x81a4 << 16) >>> 0; // S_IFREG | 0644
    const entries = readZip(buildZip([{ name: 'ok.txt', data: text('x'), externalAttrs: attrs }]));
    expect(entries[0].name).toBe('ok.txt');
  });

  // ── ENCRYPTION / UNSUPPORTED FEATURES ─────────────────────────────────────────────────────
  it('refuses an encrypted entry', () => {
    refuses(buildZip([{ name: 'a.txt', data: text('x'), flags: 0x0001 }]), /encrypted/);
  });

  it('refuses a strongly-encrypted entry', () => {
    refuses(buildZip([{ name: 'a.txt', data: text('x'), flags: 0x0040 }]), /encrypted/);
  });

  it('refuses an unsupported compression method', () => {
    refuses(buildZip([{ name: 'a.txt', data: text('x'), method: 99 }]), /unsupported compression method/);
  });

  it('refuses an entry name containing a NUL byte', () => {
    refuses(buildZip([{ name: 'a.txt\0.png', data: text('x') }]), /NUL byte/);
  });

  it('refuses an empty entry name', () => {
    refuses(buildZip([{ name: '', data: text('x') }]), /empty name/);
  });

  // ── SIZE / BOMB LIMITS ────────────────────────────────────────────────────────────────────
  it('refuses more entries than the limit allows', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, data: text('x') }));
    expect(() => readZip(buildZip(many), { ...DEFAULT_ZIP_LIMITS, maxEntries: 3 }))
      .toThrow(/more than the 3 allowed/);
  });

  it('refuses an entry over the per-entry size limit', () => {
    const zip = buildZip([{ name: 'big', data: Buffer.alloc(5000, 0x41) }]);
    expect(() => readZip(zip, { ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 1000 }))
      .toThrow(/over the per-entry limit/);
  });

  it('refuses an archive over the total size limit', () => {
    const zip = buildZip([
      { name: 'a', data: Buffer.alloc(800, 0x41) },
      { name: 'b', data: Buffer.alloc(800, 0x42) },
    ]);
    expect(() => readZip(zip, { ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 10_000, maxTotalBytes: 1000 }))
      .toThrow(/more than the allowed total size/);
  });

  // The classic zip bomb: highly-compressible data inflating far beyond its stored size.
  it('refuses an implausible compression ratio', () => {
    const zip = buildZip([{ name: 'bomb', data: Buffer.alloc(2_000_000, 0) }]);
    expect(() => readZip(zip, { ...DEFAULT_ZIP_LIMITS, ratioFloorBytes: 1024, maxCompressionRatio: 10 }))
      .toThrow(/implausible compression ratio/);
  });

  // A tiny file of zeroes compresses absurdly well and is not an attack. Without the floor the
  // ratio check would reject ordinary archives.
  it('does NOT flag a tiny highly-compressible file', () => {
    const zip = buildZip([{ name: 'small', data: Buffer.alloc(200, 0) }]);
    expect(readZip(zip, { ...DEFAULT_ZIP_LIMITS, maxCompressionRatio: 10 })[0].name).toBe('small');
  });

  // ── INTERNAL CONSISTENCY ──────────────────────────────────────────────────────────────────
  // The central directory is authoritative, so a disagreement between it and the actual bytes
  // is precisely the inconsistency an attacker uses to get a validator and a filesystem to see
  // different things. Refuse rather than pick a winner.
  it('refuses when the declared size disagrees with the real data', () => {
    refuses(buildZip([{ name: 'a.txt', data: text('hello'), declaredSize: 99 }]),
      /does not match its declared size/);
  });

  it('refuses a corrupt central directory', () => {
    const zip = buildZip([{ name: 'a.txt', data: text('x') }]);
    const eocd = zip.length - 22;
    zip.writeUInt32LE(zip.readUInt32LE(eocd + 16) + 3, eocd + 16); // shift the CD offset
    expect(() => readZip(zip)).toThrow(ZipRefused);
  });

  it('refuses undecompressable data', () => {
    const zip = buildZip([{ name: 'a.txt', data: text('hello') }]);
    // Corrupt the deflate stream in place; the local header still claims it is deflate.
    const lfhNameLen = zip.readUInt16LE(26);
    const dataStart = 30 + lfhNameLen;
    zip.fill(0xff, dataStart, dataStart + 4);
    expect(() => readZip(zip)).toThrow(ZipRefused);
  });
});

describe('readZip — nothing is decompressed until the whole archive is accepted', () => {
  // A refusal must cost no work AND leave no partial result, so a caller can never act on some
  // entries from an archive that turns out to be malicious three entries later.
  it('refuses on a late bad entry without returning the good ones first', () => {
    const zip = buildZip([
      { name: 'good1.txt', data: text('a') },
      { name: 'good2.txt', data: text('b') },
      { name: '../escape', data: text('c') },
    ]);
    expect(() => readZip(zip)).toThrow(/escapes/);
  });
});
