// @vitest-environment node
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
const interception = vi.hoisted(() => ({ beforeRemove: undefined as undefined | ((path: unknown) => Promise<void>) }));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: async (...args: Parameters<typeof fs.rm>) => { await interception.beforeRemove?.(args[0]); return fs.rm(...args); } };
});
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

it('serializes stale recovery across stores before a delayed removal can erase a new owner', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-lifetime-race-')));
  let continueRemoval!: () => void;
  try {
    const old = await createLifetimeStore(root, () => true).acquire('same'); await old.started(42);
    let removalReached!: () => void;
    const reached = new Promise<void>(resolve => { removalReached = resolve; });
    const paused = new Promise<void>(resolve => { continueRemoval = resolve; });
    let removals = 0;
    interception.beforeRemove = async path => {
      if (String(path).endsWith('.json') && ++removals === 1) { removalReached(); await paused; }
    };
    const first = createLifetimeStore(root, () => false).acquire('same');
    await reached;
    const second = createLifetimeStore(root, () => false).acquire('same');
    // Second finishes before releasing the first stale unlink: either rejected by
    // the shared guard, or (old behavior) granted ownership that first then erases.
    const secondResult = await Promise.allSettled([second]);
    continueRemoval();
    const results = [...await Promise.allSettled([first]), ...secondResult];
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) if (result.status === 'fulfilled') await result.value.release();
  } finally { continueRemoval?.(); interception.beforeRemove = undefined; await rm(root, { recursive: true, force: true }); }
});
