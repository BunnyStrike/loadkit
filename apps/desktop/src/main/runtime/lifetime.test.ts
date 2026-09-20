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
it('does not let an exited owner release erase a recovered owner or admit a third owner', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-lifetime-release-race-')));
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
    const releasing = old.release(); await reached;
    const contender = createLifetimeStore(root, () => false);
    const [attempt] = await Promise.allSettled([contender.acquire('same')]);
    continueRemoval(); await releasing;
    // Busy acquisition may retry after release. Either way, once the new owner
    // holds its lease, a third store must not be admitted by the old unlink.
    const replacement = attempt.status === 'fulfilled' ? attempt.value : await contender.acquire('same');
    await expect(createLifetimeStore(root, () => false).acquire('same')).rejects.toThrow('in use');
    await replacement.release();
  } finally { continueRemoval?.(); interception.beforeRemove = undefined; await rm(root, { recursive: true, force: true }); }
});
it('rejects stale started writes after recovery and does not resurrect a released lease', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-lifetime-stale-start-')));
  try {
    const old = await createLifetimeStore(root, () => true).acquire('same'); await old.started(42);
    const replacement = await createLifetimeStore(root, () => false).acquire('same');
    await expect(old.started(43)).rejects.toThrow('ownership');
    await old.release();
    await expect(createLifetimeStore(root, () => false).acquire('same')).rejects.toThrow('in use');
    await replacement.release();
    await expect(replacement.started(44)).rejects.toThrow('ownership');
    await (await createLifetimeStore(root, () => false).acquire('same')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('propagates failed cleanup while retaining its marker and allows a safe cleanup retry', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-lifetime-release-failure-')));
  try {
    const owner = await createLifetimeStore(root).acquire('same');
    interception.beforeRemove = async path => { if (String(path).endsWith('.json')) throw new Error('unlink failed'); };
    await expect(owner.release()).rejects.toThrow('unlink failed');
    await expect(createLifetimeStore(root).acquire('same')).rejects.toThrow('in use');
    interception.beforeRemove = undefined; await owner.release();
    await (await createLifetimeStore(root).acquire('same')).release();
  } finally { interception.beforeRemove = undefined; await rm(root, { recursive: true, force: true }); }
});
