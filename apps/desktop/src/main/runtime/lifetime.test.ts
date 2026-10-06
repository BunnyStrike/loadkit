// @vitest-environment node
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
const interception = vi.hoisted(() => ({ beforeRemove: undefined as undefined | ((path: unknown) => Promise<void>) }));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: async (...args: Parameters<typeof fs.rm>) => { await interception.beforeRemove?.(args[0]); return fs.rm(...args); } };
});
import { createLifetimeStore, readBootIdentity } from './lifetime';
import { digest } from './paths';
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

// Stale-marker rule: Loadkit main is a singleton (requestSingleInstanceLock), so a
// pending marker stamped by another main-process instance belongs to a dead
// process; a running marker from an earlier boot names a pid that may now belong
// to an unrelated process.
const linuxBoot = (id: string) => async () => ({ kind: 'linux' as const, id });
const markerPath = (root: string) => join(root, `${digest('same')}.json`);
async function lifetimeRoot(name: string) { return realpath(await mkdtemp(join(tmpdir(), `loadkit-lifetime-${name}-`))); }
it('replaces a pending marker left by a previous Loadkit instance', async () => {
  const root = await lifetimeRoot('previous-pending');
  try {
    await createLifetimeStore(root, () => true, { instance: 'previous' }).acquire('same');
    const current = createLifetimeStore(root, () => true, { instance: 'current' });
    const lease = await current.acquire('same'); await lease.started(42);
    await expect(current.acquire('same')).rejects.toThrow('in use');
    await lease.release(); await (await current.acquire('same')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('keeps a pending marker from this Loadkit instance in use', async () => {
  const root = await lifetimeRoot('own-pending');
  try {
    const owner = await createLifetimeStore(root, () => false, { instance: 'current' }).acquire('same');
    await expect(createLifetimeStore(root, () => false, { instance: 'current' }).acquire('same')).rejects.toThrow('in use');
    await owner.release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('replaces a legacy pending marker without an owner instance', async () => {
  const root = await lifetimeRoot('legacy-pending');
  try {
    await writeFile(markerPath(root), JSON.stringify({ nonce: 'legacy', state: 'pending' }));
    await (await createLifetimeStore(root, () => true).acquire('same')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('replaces a running marker from an earlier boot even when its pid is now alive', async () => {
  const root = await lifetimeRoot('earlier-boot');
  try {
    const old = await createLifetimeStore(root, () => true, { instance: 'previous', boot: linuxBoot('boot-a') }).acquire('same');
    await old.started(42);
    await (await createLifetimeStore(root, () => true, { instance: 'current', boot: linuxBoot('boot-b') }).acquire('same')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('keeps a running game from the same boot blocked after Loadkit restarts', async () => {
  const root = await lifetimeRoot('same-boot');
  try {
    const old = await createLifetimeStore(root, () => true, { instance: 'previous', boot: linuxBoot('boot-a') }).acquire('same');
    await old.started(42);
    await expect(createLifetimeStore(root, () => true, { instance: 'current', boot: linuxBoot('boot-a') }).acquire('same')).rejects.toThrow('in use');
    await (await createLifetimeStore(root, () => false, { instance: 'current', boot: linuxBoot('boot-a') }).acquire('same')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('treats boot times within two minutes as the same boot', async () => {
  const root = await lifetimeRoot('boot-time');
  const at = (seconds: number) => async () => ({ kind: 'time' as const, at: seconds });
  try {
    const old = await createLifetimeStore(root, () => true, { instance: 'previous', boot: at(1_000_000) }).acquire('same');
    await old.started(42);
    await expect(createLifetimeStore(root, () => true, { instance: 'current', boot: at(1_000_090) }).acquire('same')).rejects.toThrow('in use');
    await (await createLifetimeStore(root, () => true, { instance: 'current', boot: at(1_000_500) }).acquire('same')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('falls back to the pid check for a running marker without a boot identity', async () => {
  const root = await lifetimeRoot('legacy-running');
  try {
    await writeFile(markerPath(root), JSON.stringify({ nonce: 'legacy', state: 'running', pid: 42 }));
    await expect(createLifetimeStore(root, () => true, { boot: linuxBoot('boot-b') }).acquire('same')).rejects.toThrow('in use');
    await (await createLifetimeStore(root, () => false, { boot: linuxBoot('boot-b') }).acquire('same')).release();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('still blocks on malformed ownership', async () => {
  const root = await lifetimeRoot('malformed');
  try {
    await writeFile(markerPath(root), '{"nonce":"x","state":"pend');
    await expect(createLifetimeStore(root, () => false, { instance: 'current', boot: linuxBoot('boot-b') }).acquire('same')).rejects.toThrow('in use');
    await writeFile(markerPath(root), JSON.stringify({ nonce: 'x', state: 'pending', instance: 7 }));
    await expect(createLifetimeStore(root, () => false, { instance: 'current' }).acquire('same')).rejects.toThrow('in use');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('reads a boot identity for this platform', async () => {
  const boot = await readBootIdentity();
  if (process.platform === 'linux') expect(boot).toMatchObject({ kind: 'linux', id: expect.stringMatching(/\S/) });
  else expect(boot).toMatchObject({ kind: 'time', at: expect.any(Number) });
});
