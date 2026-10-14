// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ArtifactRef } from '../../shared/types';
import { adaptCatalog } from '../catalog-adapter';
import { catalogV2Schema } from '@rig/catalog/catalog-format-v2';
import live from '../fixtures/live-catalog-v2.json';
import { createSignedArtifactDownloader } from './signed-download';
import { prepareArtifact } from './artifact';
import { verifiedArchiveFiles } from './archive';

const ORIGIN = 'https://dl.getloadkit.com';
const BYTES = Buffer.from('signed bytes');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const pin = { id: '11111111-1111-4111-8111-111111111111', revision: 1 };
const origin = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({ name: 'tool.zip', originUrl: 'https://github.com/o/r/releases/download/v1/tool.zip', sha256: sha(BYTES),
  signed: { kind: 'origin', artifact: pin }, ...over });
const respond = (body: Buffer) => vi.fn(async () => new Response(new Uint8Array(body), { status: 200 }));
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'signed-dl-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const make = (fetchHttps: ReturnType<typeof respond>, extra = {}) => createSignedArtifactDownloader({ stagingDir: join(dir, 'staging'), catalogOrigin: ORIGIN, download: { fetchHttps, ...extra } });
const staged = () => { try { return readdirSync(join(dir, 'staging')); } catch { return []; } };

it('downloads an origin artifact through the pinned, hash-verified path and cleans up', async () => {
  const fetchHttps = respond(BYTES);
  expect(await make(fetchHttps)(origin())).toEqual(BYTES);
  expect(fetchHttps).toHaveBeenCalledWith('https://github.com/o/r/releases/download/v1/tool.zip', 120_000, undefined);
  expect(staged()).toEqual([]);
});

it('rejects a sha256 mismatch, an oversize body and a byteLength mismatch, leaving nothing behind', async () => {
  await expect(make(respond(Buffer.from('tampered!!!!')))(origin())).rejects.toThrow(/did not match the signed catalog \(hash-mismatch\)/);
  await expect(make(respond(BYTES), { maxBytes: 4 })(origin())).rejects.toThrow(/too-large/);
  await expect(make(respond(BYTES))(origin({ signed: { kind: 'origin', artifact: pin, byteLength: BYTES.length + 1 } }))).rejects.toThrow(/did not match/);
  expect(staged()).toEqual([]);
});

it('refuses an artifact that is not pinned by the signed catalog without touching the network', async () => {
  const fetchHttps = respond(BYTES);
  const unpinned: Partial<ArtifactRef> = origin(); delete unpinned.signed;
  await expect(make(fetchHttps)(unpinned as ArtifactRef)).rejects.toThrow(/not pinned by the signed catalog/);
  expect(fetchHttps).not.toHaveBeenCalled();
});

it('refuses a non-https origin and reports transport failures as incomplete, not as a mismatch', async () => {
  await expect(make(respond(BYTES))(origin({ originUrl: 'http://github.com/o/r/tool.zip' }))).rejects.toThrow(/could not be completed \(invalid-descriptor\)/);
  await expect(make(vi.fn(async () => { throw new Error('offline'); }) as never)(origin())).rejects.toThrow(/could not be completed \(network\)/);
});

it('downloads a hosted artifact from the configured catalog origin only', async () => {
  const deliveryId = '22222222-2222-4222-8222-222222222222';
  const hosted = (downloadPath = `/downloads/${deliveryId}/content`): ArtifactRef => ({ name: 'Catalog download', originUrl: `${ORIGIN}${downloadPath}`, sha256: sha(BYTES),
    signed: { kind: 'hosted', artifact: pin, deliveryId, downloadPath, byteLength: BYTES.length } });
  const fetchHttps = respond(BYTES);
  expect(await make(fetchHttps)(hosted())).toEqual(BYTES);
  expect(fetchHttps).toHaveBeenCalledWith(`${ORIGIN}/downloads/${deliveryId}/content`, 120_000, undefined);
  // A non-canonical path fails the signed descriptor schema before any request is made.
  fetchHttps.mockClear();
  await expect(make(fetchHttps)(hosted('//evil.example/x'))).rejects.toThrow(/could not be completed/);
  expect(fetchHttps).not.toHaveBeenCalled();
  // A catalog origin that is not https is refused.
  await expect(createSignedArtifactDownloader({ stagingDir: join(dir, 's2'), catalogOrigin: 'http://catalog.example', download: { fetchHttps } })(hosted())).rejects.toThrow(/not-https/);
});

it('apply uses the verified path exclusively when it is provided: fetch is never called', async () => {
  const fetch = vi.fn(async () => { throw new Error('unsigned fetch reached'); });
  const downloadVerified = vi.fn(async () => BYTES);
  const artifact = origin();
  const change = { kind: 'artifact' as const, stepIndex: 0, targetPath: '/x/tool.zip', artifact, summary: '' };
  expect(await prepareArtifact(change, { fetch, sha256: sha, downloadVerified })).toEqual(BYTES);
  await expect(prepareArtifact({ ...change, artifact: { ...artifact, sha256: 'e'.repeat(64) } }, { fetch, sha256: sha, downloadVerified })).rejects.toThrow('artifact sha256 mismatch');
  await expect(verifiedArchiveFiles({ ...change, kind: 'archive', targetPath: '/x' }, { fetch, sha256: sha, downloadVerified })).rejects.toThrow(/archive/);
  expect(fetch).not.toHaveBeenCalled();
  expect(downloadVerified).toHaveBeenCalledTimes(3);
});

it('live catalog recipes are installable only through this path: every artifact carries a signed pin and sha256', () => {
  const games = adaptCatalog(catalogV2Schema.parse(live), ORIGIN);
  const refs = games.flatMap(g => g.recipes.flatMap(r => r.steps.flatMap(s => [s.artifact, s.prefixExecArtifact].filter(Boolean) as ArtifactRef[])));
  expect(refs.length).toBeGreaterThan(0);
  for (const ref of refs) { expect(ref.signed).toBeDefined(); expect(ref.sha256).toMatch(/^[a-f0-9]{64}$/); expect(ref.originUrl.startsWith('https://')).toBe(true); }
});
