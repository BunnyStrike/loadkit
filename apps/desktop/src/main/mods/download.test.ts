// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOWNLOAD_REFUSAL, downloadModArchive, ModDownloadError } from './download';
import { FAKE_MOD } from './__fixtures__/fake-mod';
import { THEY_HUNGER } from './__fixtures__/they-hunger';
import type { ModRelease } from '../../shared/mods';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const bytes = Buffer.from('synthetic they hunger archive');
const release: ModRelease = {
  ...THEY_HUNGER,
  archive: { format: '7z', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
};
const respond = (body: Buffer) => vi.fn(async () => new Response(new Uint8Array(body), { headers: { 'content-length': String(body.length) } }));
async function dir() {
  const d = await mkdtemp(join(tmpdir(), 'mod-download-'));
  roots.push(d);
  return d;
}

it('fetches the publisher URL and keeps the file only when size and hash match', async () => {
  const d = await dir();
  const fetchHttps = respond(bytes);
  const file = await downloadModArchive(release, d, { fetchHttps });
  expect(fetchHttps).toHaveBeenCalledWith(THEY_HUNGER.downloadUrl, expect.any(Number), undefined);
  expect(await readFile(file)).toEqual(bytes);
});

it.each([
  ['a different file', Buffer.from('synthetic they hunger archivE')],
  ['a truncated file', bytes.subarray(0, 10)],
  ['an oversized file', Buffer.concat([bytes, Buffer.from('x')])],
])('rejects %s and leaves nothing behind', async (_label, body) => {
  const d = await dir();
  await expect(downloadModArchive(release, d, { fetchHttps: respond(body) })).rejects.toMatchObject({
    message: "The download changed or isn't available. Loadkit didn't install anything.",
    kind: 'changed',
  });
  expect(await readdir(d)).toEqual([]);
});

it('reports network failures without claiming a bad file', async () => {
  const d = await dir();
  const fetchHttps = vi.fn(async () => { throw new Error('offline'); });
  await expect(downloadModArchive(release, d, { fetchHttps })).rejects.toMatchObject({ message: expect.stringMatching(/They Hunger could not be downloaded/), kind: 'failed' });
});

it('refuses a non-https publisher URL', async () => {
  const d = await dir();
  await expect(downloadModArchive({ ...release, downloadUrl: 'http://files.runthinkshootlive.com/x.7z' }, d)).rejects.toThrow(/https/);
});

it('pins the inspected RTSL release', () => {
  expect(THEY_HUNGER.downloadUrl).toBe('https://files.runthinkshootlive.com/half-life-1/hl1-sp-they-hunger-with-steamfix.7z');
  expect(THEY_HUNGER.archive).toMatchObject({ bytes: 47437198, sha256: expect.stringMatching(/^1a3e45ba/) });
});

it('clears leftovers from an interrupted download first', async () => {
  const d = await dir();
  await writeFile(join(d, 'old.7z'), 'x');
  await writeFile(join(d, '.old.7z.abc.part'), 'x');
  const file = await downloadModArchive(release, d, { fetchHttps: respond(bytes) });
  expect(await readdir(d)).toEqual([file.split('/').pop()]);
});

it('explains a missing publisher file and a user cancel', async () => {
  const d = await dir();
  const gone = vi.fn(async () => new Response('gone', { status: 404 }));
  const refusal = await downloadModArchive(release, d, { fetchHttps: gone }).catch((e) => e);
  expect(refusal).toBeInstanceOf(ModDownloadError);
  expect(refusal).toMatchObject({ message: DOWNLOAD_REFUSAL, kind: 'unavailable' });
  const controller = new AbortController();
  controller.abort();
  const aborted = vi.fn(async () => { throw new DOMException('aborted', 'AbortError'); });
  await expect(downloadModArchive(release, d, { fetchHttps: aborted, signal: controller.signal })).rejects.toMatchObject({ message: expect.stringMatching(/canceled/), kind: 'canceled' });
});

it.each([
  ['a 404 page', () => new Response('<html>Not found</html>', { status: 404 })],
  ['an HTML page served with a 200', () => new Response('<html><body>Moved</body></html>', { status: 200, headers: { 'content-length': '31' } })],
])('gives the same plain refusal for %s and writes nothing', async (_label, response) => {
  const d = await dir();
  await expect(downloadModArchive(release, d, { fetchHttps: vi.fn(async () => response()) })).rejects.toMatchObject({ message: DOWNLOAD_REFUSAL });
  expect(await readdir(d)).toEqual([]);
});

it('downloads any mod by its own release: the format names the file and the title the message', async () => {
  const d = await dir();
  const zip: ModRelease = { ...FAKE_MOD, downloadUrl: 'https://files.example.com/fake.zip', archive: { format: 'zip', bytes: bytes.length, sha256: release.archive.sha256 } };
  const fetchHttps = respond(bytes);
  const file = await downloadModArchive(zip, d, { fetchHttps });
  expect(file.endsWith('.zip')).toBe(true);
  expect(fetchHttps).toHaveBeenCalledWith('https://files.example.com/fake.zip', expect.any(Number), undefined);
  const offline = vi.fn(async () => { throw new Error('offline'); });
  await expect(downloadModArchive(zip, d, { fetchHttps: offline })).rejects.toThrow(/Fake Mod could not be downloaded/);
});

it('never starts a download above the 512 MiB ceiling', async () => {
  const d = await dir();
  const fetchHttps = vi.fn();
  await expect(downloadModArchive({ ...release, archive: { ...release.archive, bytes: 512 * 1024 * 1024 + 1 } }, d, { fetchHttps })).rejects.toThrow(/512 MiB/);
  expect(fetchHttps).not.toHaveBeenCalled();
});
