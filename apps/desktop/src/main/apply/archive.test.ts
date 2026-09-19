import { describe, it, expect, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { planArchive, readArchiveManifest, writeArchive } from './archive';
import type { FileBackup, PlannedChange, StepEntry } from './types';

type ArchiveChange = Extract<PlannedChange, { kind: 'archive' }>;

// Minimal zip writer, same approach as zip.test.ts — needed here to build archives that collide
// with existing files and to forge an entry that escapes the destination.
function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const e of entries) {
    const body = deflateRawSync(e.data);
    const name = Buffer.from(e.name, 'utf8');
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(body.length, 18); lfh.writeUInt32LE(e.data.length, 22);
    lfh.writeUInt16LE(name.length, 26);
    locals.push(lfh, name, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10); cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    centrals.push(cd, name);
    offset += lfh.length + name.length + body.length;
  }
  const localBuf = Buffer.concat(locals); const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(localBuf.length, 16);
  return Buffer.concat([localBuf, cdBuf, eocd]);
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const INSTALL = '/games/Dead Space 2';

function makeDeps(zip: Buffer, existing: Record<string, Buffer> = {}, over: Record<string, unknown> = {}) {
  const disk = new Map<string, Buffer>(Object.entries(existing));
  const deps = {
    fetch: vi.fn(async (url: string) => ({
      ok: true, status: 200, url, arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length),
    })),
    sha256: vi.fn((b: Buffer) => sha(b)),
    writeFile: vi.fn((p: string, b: Buffer) => { disk.set(p, b); }),
    readFileBytes: vi.fn((p: string) => disk.get(p) ?? null),
    exists: vi.fn((p: string) => disk.has(p)),
    mkdirSync: vi.fn(),
    rename: vi.fn((from: string, to: string) => {
      const b = disk.get(from);
      if (b === undefined) throw new Error(`rename: missing ${from}`);
      disk.delete(from); disk.set(to, b);
    }),
    ...over,
  };
  return { deps: deps as never, disk };
}

function change(zip: Buffer, dest = ''): ArchiveChange {
  return {
    kind: 'archive', stepIndex: 0, targetPath: dest ? `${INSTALL}/${dest}` : INSTALL,
    artifact: { name: 'MarkerPatch', originUrl: 'https://example.com/mp.zip', sha256: sha(zip) },
    summary: 'Extract MarkerPatch',
  };
}

describe('planArchive', () => {
  const facts = { installDir: INSTALL };
  const step = (over: Partial<StepEntry> = {}): StepEntry => ({
    kind: 'archive',
    artifact: { name: 'MarkerPatch', originUrl: 'https://example.com/mp.zip', sha256: 'abc' },
    ...over,
  });

  it('is pure — plans without fetching or touching disk', () => {
    const r = planArchive(step(), 0, facts);
    expect(r.status).toBe('planned');
  });

  it('an empty or "." dest means the install dir itself', () => {
    for (const dest of [undefined, '', '.']) {
      const r = planArchive(step({ artifactDest: dest }), 0, facts);
      expect(r.status === 'planned' && r.change.targetPath).toBe(INSTALL);
    }
  });

  it('resolves a subdirectory dest under the install dir', () => {
    const r = planArchive(step({ artifactDest: 'mods/x' }), 0, facts);
    expect(r.status === 'planned' && r.change.targetPath).toBe(`${INSTALL}/mods/x`);
  });

  it('REFUSES a dest that escapes the install dir', () => {
    const r = planArchive(step({ artifactDest: '../../etc' }), 0, facts);
    expect(r.status).toBe('refused');
  });

  it('falls back to manual when the step has no artifact', () => {
    const r = planArchive({ kind: 'archive' }, 0, facts);
    expect(r.status).toBe('manual');
  });
});

describe('writeArchive — verify before ANY byte reaches disk', () => {
  it('builds a verified manifest with absolute paths, sizes and hashes without writing', async () => {
    const zip = buildZip([
      { name: 'dinput8.dll', data: Buffer.from('MZ') },
      { name: 'cfg/patch.ini', data: Buffer.from('on=1\n') },
    ]);
    const { deps, disk } = makeDeps(zip);
    const manifest = await readArchiveManifest(change(zip), deps);
    expect(manifest).toEqual([
      { path: `${INSTALL}/dinput8.dll`, size: 2, sha256: sha(Buffer.from('MZ')) },
      { path: `${INSTALL}/cfg/patch.ini`, size: 5, sha256: sha(Buffer.from('on=1\n')) },
    ]);
    expect(disk.size).toBe(0);
  });

  it('extracts every file to its resolved path', async () => {
    const zip = buildZip([
      { name: 'dinput8.dll', data: Buffer.from('MZ-payload') },
      { name: 'MarkerPatch.ini', data: Buffer.from('CheckLAAPatch = 0\n') },
      { name: 'achievements/img/0.png', data: Buffer.from('png') },
    ]);
    const { deps, disk } = makeDeps(zip);
    const written = await writeArchive(change(zip), deps, () => {});
    expect(written).toHaveLength(3);
    expect(disk.get(`${INSTALL}/dinput8.dll`)!.toString()).toBe('MZ-payload');
    expect(disk.get(`${INSTALL}/achievements/img/0.png`)!.toString()).toBe('png');
  });

  it('publishes each file via temp+rename, never writing the final path directly', async () => {
    const zip = buildZip([{ name: 'a.txt', data: Buffer.from('x') }]);
    const { deps } = makeDeps(zip);
    await writeArchive(change(zip), deps, () => {});
    const writes = (deps as never as { writeFile: { mock: { calls: [string][] } } }).writeFile.mock.calls;
    for (const [p] of writes) expect(p.endsWith('.tmp')).toBe(true);
  });

  // THE ordering property, inherited from artifact.ts: a bad download leaves the filesystem
  // completely untouched, so there is nothing to clean up.
  it('writes NOTHING when the sha256 does not match', async () => {
    const zip = buildZip([{ name: 'a.txt', data: Buffer.from('x') }]);
    const c = { ...change(zip), artifact: { ...change(zip).artifact, sha256: 'deadbeef' } };
    const { deps, disk } = makeDeps(zip);
    await expect(writeArchive(c, deps, () => {})).rejects.toThrow(/sha256 mismatch/);
    expect(disk.size).toBe(0);
  });

  it('writes NOTHING when a LATE entry escapes the destination', async () => {
    // readZip refuses the whole archive before decompressing anything, so the two good entries
    // ahead of the bad one must never reach disk.
    const zip = buildZip([
      { name: 'good1.txt', data: Buffer.from('a') },
      { name: 'good2.txt', data: Buffer.from('b') },
      { name: '../../escape.txt', data: Buffer.from('c') },
    ]);
    const { deps, disk } = makeDeps(zip);
    await expect(writeArchive(change(zip), deps, () => {})).rejects.toThrow(/refused/);
    expect(disk.size).toBe(0);
  });

  it('refuses a non-https origin without fetching', async () => {
    const zip = buildZip([{ name: 'a.txt', data: Buffer.from('x') }]);
    const c = { ...change(zip), artifact: { ...change(zip).artifact, originUrl: 'http://example.com/mp.zip' } };
    const { deps } = makeDeps(zip);
    await expect(writeArchive(c, deps, () => {})).rejects.toThrow(/must be https/);
    expect((deps as never as { fetch: { mock: { calls: unknown[] } } }).fetch.mock.calls).toHaveLength(0);
  });

  // A same-origin https request can still 30x to an http mirror; an attacker only needs one hop.
  it('refuses when the response redirected to http, even though the request was https', async () => {
    const zip = buildZip([{ name: 'a.txt', data: Buffer.from('x') }]);
    const { deps, disk } = makeDeps(zip, {}, {
      fetch: vi.fn(async () => ({
        ok: true, status: 200, url: 'http://evil.example/mp.zip',
        arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length),
      })),
    });
    await expect(writeArchive(change(zip), deps, () => {})).rejects.toThrow(/after redirect/);
    expect(disk.size).toBe(0);
  });

  it('surfaces a failed download as an error, not a silent no-op', async () => {
    const zip = buildZip([{ name: 'a.txt', data: Buffer.from('x') }]);
    const { deps } = makeDeps(zip, {}, {
      fetch: vi.fn(async (url: string) => ({ ok: false, status: 404, url, arrayBuffer: async () => new ArrayBuffer(0) })),
    });
    await expect(writeArchive(change(zip), deps, () => {})).rejects.toThrow(/download failed \(404\)/);
  });

  it('refuses two entries writing to the same path', async () => {
    // Built by hand: a well-behaved zipper would not produce this, which is why it is worth a test.
    const zip = buildZip([
      { name: 'a.txt', data: Buffer.from('first') },
      { name: 'a.txt', data: Buffer.from('second') },
    ]);
    const { deps, disk } = makeDeps(zip);
    await expect(writeArchive(change(zip), deps, () => {})).rejects.toThrow(/two entries write to/);
    expect(disk.size).toBe(0);
  });

  it('never chmods — an extracted game patch is data, not an executable', async () => {
    const zip = buildZip([{ name: 'dinput8.dll', data: Buffer.from('MZ') }]);
    const { deps } = makeDeps(zip);
    await writeArchive(change(zip), deps, () => {});
    expect((deps as never as Record<string, unknown>).chmod).toBeUndefined();
  });
});

describe('writeArchive — backups', () => {
  it('reports a null backup for each file it CREATES, so revert deletes them', async () => {
    const zip = buildZip([
      { name: 'dinput8.dll', data: Buffer.from('MZ') },
      { name: 'MarkerPatch.ini', data: Buffer.from('ini') },
    ]);
    const { deps } = makeDeps(zip);
    const backups: FileBackup[] = [];
    await writeArchive(change(zip), deps, (b) => backups.push(b));
    expect(backups).toHaveLength(2);
    for (const b of backups) expect(b.base64).toBeNull();
  });

  // The case that matters for a second install, or a user's own edited ini: the ORIGINAL bytes
  // must be captured, not the extraction's own output.
  it('captures the ORIGINAL bytes of a file it overwrites', async () => {
    const zip = buildZip([{ name: 'MarkerPatch.ini', data: Buffer.from('NEW') }]);
    const { deps } = makeDeps(zip, { [`${INSTALL}/MarkerPatch.ini`]: Buffer.from('MY OWN SETTINGS') });
    const backups: FileBackup[] = [];
    await writeArchive(change(zip), deps, (b) => backups.push(b));
    expect(backups).toHaveLength(1);
    expect(Buffer.from(backups[0].base64!, 'base64').toString()).toBe('MY OWN SETTINGS');
  });

  // Ordering is the recoverability property: a backup taken AFTER its write would record the new
  // bytes and revert would restore the patch instead of removing it.
  it('takes every backup BEFORE any file is written', async () => {
    const zip = buildZip([
      { name: 'a.txt', data: Buffer.from('A') },
      { name: 'b.txt', data: Buffer.from('B') },
    ]);
    const order: string[] = [];
    const { deps } = makeDeps(zip, {}, {
      writeFile: vi.fn((p: string) => { order.push(`write:${p}`); }),
      rename: vi.fn(() => {}),
    });
    await writeArchive(change(zip), deps, (b) => order.push(`backup:${b.path}`));
    const firstWrite = order.findIndex((o) => o.startsWith('write:'));
    const lastBackup = order.map((o) => o.startsWith('backup:')).lastIndexOf(true);
    expect(lastBackup).toBeLessThan(firstWrite);
  });
});
