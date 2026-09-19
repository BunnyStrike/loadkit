// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { ensureGogBackend } from './backend-provision';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'loadkit-gog-backend-'));
  dirs.push(root);
  const bytes = Buffer.from('qualified backend fixture');
  const artifact = {
    revision: 'a'.repeat(40), version: '1.0.0', url: 'https://example.com/gogdl',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  return { root, bytes, artifact };
}

it('downloads the pinned artifact atomically and reuses the verified file', async () => {
  const f = await fixture();
  const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => f.bytes }));
  const first = await ensureGogBackend(f.root, f.artifact, fetch as never);
  expect(first).toMatchObject({ sha256: f.artifact.sha256, revision: f.artifact.revision });
  expect(await readFile(first.executable)).toEqual(f.bytes);
  const second = await ensureGogBackend(f.root, f.artifact, fetch as never);
  expect(second).toEqual(first);
  expect(fetch).toHaveBeenCalledOnce();
});

it('replaces a corrupt cached backend only after the replacement hash matches', async () => {
  const f = await fixture();
  const path = join(f.root, f.artifact.revision, 'gogdl');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(f.root, f.artifact.revision), { recursive: true });
  await writeFile(path, 'corrupt');
  const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => f.bytes }));
  expect((await ensureGogBackend(f.root, f.artifact, fetch as never)).executable).toBe(path);
  expect(await readFile(path)).toEqual(f.bytes);
});

it('keeps a corrupt cached file untouched when the download is not the pinned artifact', async () => {
  const f = await fixture();
  const path = join(f.root, f.artifact.revision, 'gogdl');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(f.root, f.artifact.revision), { recursive: true });
  await writeFile(path, 'existing-corrupt');
  await expect(ensureGogBackend(f.root, f.artifact,
    (async () => ({ ok: true, arrayBuffer: async () => Buffer.from('wrong') })) as never)).rejects.toThrow('verified');
  expect(await readFile(path, 'utf8')).toBe('existing-corrupt');
});
