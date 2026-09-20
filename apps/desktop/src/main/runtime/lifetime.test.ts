// @vitest-environment node
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createLifetimeStore } from './lifetime';
it('blocks unknown interrupted launch intent and releases only confirmed absent processes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-lifetime-')));
  try {
    const store = createLifetimeStore(root, () => true), hold = await store.acquire('id');
    await expect(createLifetimeStore(root, () => false).acquire('id')).rejects.toThrow('in use');
    await hold.started(42);
    await expect(createLifetimeStore(root, () => true).acquire('id')).rejects.toThrow('in use');
    const recovered = await createLifetimeStore(root, () => false).acquire('id'); await recovered.release();
    await (await store.acquire('id')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
