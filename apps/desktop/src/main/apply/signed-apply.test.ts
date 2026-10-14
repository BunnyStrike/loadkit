// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalogV2Schema } from '@rig/catalog/catalog-format-v2';
import { adaptCatalog } from '../catalog-adapter';
import { createQualifiedRecipeService } from './qualified-service';
import { createSignedArtifactDownloader } from './signed-download';
import { applyRecipe, hasRevertRecord, planRecipe, recipeApplyStatus, revertRecipe, type ApplyDeps, type RevertDeps } from './index';

// A signed hosted-archive recipe, adapted exactly as packaged builds adapt it, then planned, applied
// and reverted through the real qualification gate, apply/revert engine and signed downloader on a
// real temp directory. Only the network (https fetch) and the executable fingerprint are faked.
function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const e of entries) {
    const body = deflateRawSync(e.data); const name = Buffer.from(e.name, 'utf8');
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(body.length, 18); lfh.writeUInt32LE(e.data.length, 22); lfh.writeUInt16LE(name.length, 26);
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
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(localBuf.length, 16);
  return Buffer.concat([localBuf, cdBuf, eocd]);
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const ORIGIN = 'https://dl.getloadkit.com';
const pin = { id: '10000000-0000-4000-8000-00000000000a', revision: 1 };
const deliveryId = '10000000-0000-4000-8000-00000000000b';
const DOWNLOAD_PATH = `/downloads/${deliveryId}/content`;
const CONTENT_URL = `${ORIGIN}${DOWNLOAD_PATH}`;
const EXE = 'a'.repeat(64);
const ZIP = buildZip([{ name: 'MarkerPatch.ini', data: Buffer.from('CheckLAAPatch = 0\n') }, { name: 'plugins/marker.dll', data: Buffer.from('MZ-marker') }]);

const signedCatalog = catalogV2Schema.parse({
  schemaVersion: 2,
  games: [{
    id: '10000000-0000-4000-8000-0000000000aa', name: 'Game', slug: 'game', summary: '', steamAppId: '123',
    recipes: [{
      id: '10000000-0000-4000-8000-000000000001', title: 'MarkerPatch', slug: 'mp', category: 'patch', riskClass: 'standard',
      problem: 'P', intro: 'I', prerequisites: '', caveats: '', appliesTo: ['generic-desktop'],
      provenance: [{ url: 'https://example.com/x', supports: 's' }],
      verifiedOn: [{ deviceClass: 'generic-desktop', date: '2026-10-10', observed: 'ok' }],
      qualification: { version: 1, profiles: [{ store: 'steam', appId: '123', os: 'windows', arch: 'x64', launcher: 'steam', runner: 'independent',
        executable: 'game.exe', sha256: EXE, checkedOn: '2026-10-10', evidence: 'https://example.com/test', observed: 'Tested' }] },
      automaticApply: false,
      steps: [{ kind: 'archive', artifact: pin, artifactDest: 'mods' }],
      downloads: [{ artifact: pin, deliveryId, sha256: sha(ZIP), byteLength: ZIP.length, downloadPath: DOWNLOAD_PATH }],
    }],
  }],
});

let root: string; let install: string; let userData: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'signed-apply-'));
  install = join(root, 'Game'); userData = join(root, 'userData');
  mkdirSync(install, { recursive: true }); mkdirSync(userData, { recursive: true });
  writeFileSync(join(install, 'game.exe'), 'exe');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function build(served: Buffer, state: { blocked: string | null } = { blocked: null }) {
  const games = adaptCatalog(signedCatalog, ORIGIN);
  const entry = games[0].recipes[0];
  const journal = { userDataDir: userData, fs: { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync } } as never;
  // Serves the bytes only at the exact signed URL, as an https response.
  const fetchHttps = vi.fn(async (url: string) => {
    const ok = url === CONTENT_URL;
    const res = new Response(ok ? new Uint8Array(served) : 'not found', { status: ok ? 200 : 404 });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  });
  const downloadVerified = createSignedArtifactDownloader({ stagingDir: join(root, 'staging'), catalogOrigin: ORIGIN, download: { fetchHttps } });
  const facts = { installDir: install, downloadsDir: join(root, 'dl') };
  const engine = (gameKey: string): ApplyDeps => ({
    readFile: p => (existsSync(p) ? readFileSync(p, 'utf-8') : null), exists: p => existsSync(p),
    readFileBytes: p => (existsSync(p) ? readFileSync(p) : null), writeFileBytes: (p, b) => writeFileSync(p, b),
    deleteFile: p => rmSync(p, { force: true }), writeFile: (p, s) => writeFileSync(p, s),
    fetch: () => Promise.reject(new Error('Unsigned downloads are disabled while the signed catalog is active.')), downloadVerified,
    sha256: sha, mkdirSync: (p, o) => void mkdirSync(p, o), rename: renameSync, journal, gameKey, now: () => '2026-10-13T00:00:00.000Z',
    removeDirIfEmpty: p => { try { rmdirSync(p); } catch { /* not empty */ } },
  });
  const revertDeps: RevertDeps = { gameKey: 'steam:123', writeFileBytes: (p, b) => writeFileSync(p, b), deleteFile: p => rmSync(p, { force: true }),
    removeDirIfEmpty: p => { try { rmdirSync(p); } catch { /* not empty */ } }, journal };
  const planDeps = { readFile: (p: string) => (existsSync(p) ? readFileSync(p, 'utf-8') : null), exists: (p: string) => existsSync(p) };
  const service = createQualifiedRecipeService({
    installed: () => [{ store: 'steam', appId: '123', name: 'Game', installDir: install }],
    games: async () => games, environment: () => ({ os: 'windows', arch: 'x64', deviceClass: 'generic-desktop' }),
    applyBlocked: async () => state.blocked,
    fingerprint: async () => EXE,
    plan: (r, i) => planRecipe(r, { ...facts, installDir: i.installDir }, planDeps),
    status: (r, _i, key) => recipeApplyStatus(r, { ...engine(key), ...planDeps, facts, archiveManifest: async () => null }),
    hasRevertRecord: (id, key) => hasRevertRecord(journal, id, key),
    apply: (r, _i, key, context) => applyRecipe(r, facts, { ...engine(key), authority: context }),
  });
  return { entry, service, fetchHttps, revertDeps, request: { recipe: entry, gameKey: 'steam:123', installDir: install } };
}
const files = () => readdirSync(install, { recursive: true }).map(String).sort();

it('plans, applies and reverts a signed hosted archive recipe end to end', async () => {
  const { entry, service, fetchHttps, revertDeps, request } = build(ZIP);
  const plan = await service.plan(request);
  expect(plan.refused).toEqual([]);
  expect(plan.planned).toHaveLength(1);
  expect(plan.planned[0].kind).toBe('archive');
  expect(await service.apply(request)).toMatchObject({ ok: true, appliedCount: 1 });
  expect(fetchHttps.mock.calls.map(c => c[0])).toEqual([CONTENT_URL]);
  expect(readFileSync(join(install, 'mods', 'MarkerPatch.ini'), 'utf8')).toBe('CheckLAAPatch = 0\n');
  expect(readFileSync(join(install, 'mods', 'plugins', 'marker.dll'), 'utf8')).toBe('MZ-marker');
  expect((await service.status(request)).applied).toBe(true);
  expect((await revertRecipe(entry.id, revertDeps)).ok).toBe(true);
  // Every extracted file and the subdirectory it created are gone; the archive's own (empty) target is kept.
  expect(files()).toEqual(['game.exe', 'mods']);
  expect(readdirSync(join(install, 'mods'))).toEqual([]);
  expect(hasRevertRecord(revertDeps.journal, entry.id, 'steam:123')).toBe(false);
  expect(readdirSync(join(root, 'staging'))).toEqual([]);
});

it('refuses an archive one byte larger than the signed size and leaves the install untouched', async () => {
  const { service, request } = build(Buffer.concat([ZIP, Buffer.from([0])]));
  const result = await service.apply(request);
  expect(result.ok).toBe(false);
  expect((result as { reason: string }).reason).toMatch(/did not match the signed catalog/);
  expect(files()).toEqual(['game.exe']);
  expect(readdirSync(join(root, 'staging'))).toEqual([]);
});

it('a stale-policy block refuses Apply with its reason but status still reports the real install state', async () => {
  const state = { blocked: null as string | null };
  const { service, request, fetchHttps } = build(ZIP, state);
  state.blocked = 'The catalog policy is out of date.';
  expect(await service.apply(request)).toEqual({ ok: false, reason: 'The catalog policy is out of date.' });
  expect(fetchHttps).not.toHaveBeenCalled();
  expect(files()).toEqual(['game.exe']);
  expect((await service.status(request)).applied).toBe(false);
  state.blocked = null;
  expect(await service.apply(request)).toMatchObject({ ok: true });
  state.blocked = 'The catalog policy is out of date.';
  expect(await service.apply(request)).toEqual({ ok: false, reason: 'The catalog policy is out of date.' });
  expect(await service.status(request)).toMatchObject({ applied: true, canRevert: true });
  expect(readFileSync(join(install, 'mods', 'MarkerPatch.ini'), 'utf8')).toBe('CheckLAAPatch = 0\n');
});
