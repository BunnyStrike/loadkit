import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ensurePinnedBackend } from './backend-provision';

const bytes = Buffer.from('#!/usr/bin/env python3\nPK');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const artifact = { revision: 'legendary-0.21.1', version: '0.21.1', sha256, url: 'https://example.test/legendary' };
const ok = async () => ({ ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer });

it('provisions a non-gogdl backend under its own file name and revision label', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lk-backend-'));
  const result = await ensurePinnedBackend(root, artifact, 'legendary', ok);
  expect(result).toEqual({ path: join(root, 'legendary-0.21.1', 'legendary'), sha256, revision: 'legendary-0.21.1' });
  expect(await readFile(result.path)).toEqual(bytes);
});
it('refuses a backend whose bytes do not match the pin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lk-backend-'));
  await expect(ensurePinnedBackend(root, { ...artifact, sha256: 'a'.repeat(64) }, 'legendary', ok)).rejects.toThrow(/could not be verified/);
});
it('rejects unsafe file names', async () => {
  await expect(ensurePinnedBackend('/tmp', artifact, '../x', ok)).rejects.toThrow(/not qualified/);
});
