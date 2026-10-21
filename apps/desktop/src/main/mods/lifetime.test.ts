// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModLifetime } from './lifetime';
import type { ModInstallation } from './installation';
import { windowsProcessActivity, type Activity } from './activity';
const roots: string[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(async () => {
  vi.useRealTimers();
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
it('retains exclusion after the Steam wrapper exits and through a service restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mod-lifetime-'));
  roots.push(root);
  let activity: Activity = 'idle';
  const i = { id: 'a'.repeat(64) } as ModInstallation;
  const first = createModLifetime(
    root,
    async () => activity,
    async () => undefined,
  );
  await first.markLaunch(i);
  expect(await first.inspect(i)).toBe('unknown');
  const restarted = createModLifetime(
    root,
    async () => activity,
    async () => undefined,
  );
  expect(await restarted.inspect(i)).toBe('unknown');
  activity = 'running';
  expect(await restarted.inspect(i)).toBe('running');
  activity = 'unknown';
  expect(await restarted.inspect(i)).toBe('unknown');
  activity = 'idle';
  expect(await restarted.inspect(i)).toBe('idle');
});

it('serializes an old idle observation before a new handoff marker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mod-lifetime-race-'));
  roots.push(root);
  const i = { id: 'b'.repeat(64), canonicalRoot: 'D:\\Games\\Half Life' } as ModInstallation;
  let output = JSON.stringify({ ExecutablePath: 'D:\\Games\\Half Life\\hl.exe' });
  let deferred: Promise<Activity> | undefined;
  const lifetime = createModLifetime(
    root,
    async () => deferred ?? windowsProcessActivity(i, output),
    async () => undefined,
  );
  await lifetime.markLaunch(i);
  expect(await lifetime.inspect(i)).toBe('running');
  let resolve!: (activity: Activity) => void;
  deferred = new Promise((r) => {
    resolve = r;
  });
  const oldObservation = lifetime.inspect(i);
  const newLaunch = lifetime.markLaunch(i);
  resolve('idle');
  await oldObservation;
  await newLaunch;
  deferred = undefined;
  output = '[]';
  expect(await lifetime.inspect(i)).toBe('unknown');
});

it('clears only a conclusively failed current attempt and preserves newer handoffs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mod-lifetime-cancel-'));
  roots.push(root);
  const i = { id: 'c'.repeat(64) } as ModInstallation;
  const lifetime = createModLifetime(
    root,
    async () => 'idle',
    async () => undefined,
  );
  const old = await lifetime.markLaunch(i),
    current = await lifetime.markLaunch(i);
  await lifetime.cancelLaunch(i, old);
  expect(await lifetime.inspect(i)).toBe('unknown');
  await lifetime.cancelLaunch(i, current);
  expect(await lifetime.inspect(i)).toBe('idle');
});

const bootA = { kind: 'linux' as const, id: '23f4f52e-fb0f-4c35-92a2-e37f6dbdcb3f' };
const bootB = { kind: 'linux' as const, id: '7d8218e8-bcfe-426a-8b4e-9478113e6a16' };
it('clears an unobserved handoff only after a confirmed new boot and an idle process scan', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mod-reboot-'));
  roots.push(root);
  const i = { id: 'd'.repeat(64) } as ModInstallation;
  await createModLifetime(
    root,
    async () => 'idle',
    async () => bootA,
  ).markLaunch(i);
  expect(
    await createModLifetime(
      root,
      async () => 'idle',
      async () => bootA,
    ).inspect(i),
  ).toBe('unknown');
  expect(
    await createModLifetime(
      root,
      async () => 'unknown',
      async () => bootB,
    ).inspect(i),
  ).toBe('unknown');
  expect(JSON.parse(await readFile(join(root, i.id, 'launch.json'), 'utf8')).phase).toBe('awaiting-engine');
  expect(
    await createModLifetime(
      root,
      async () => 'idle',
      async () => bootB,
    ).inspect(i),
  ).toBe('idle');
  await expect(readFile(join(root, i.id, 'launch.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});
it.each(['missing', 'unavailable', 'mismatched', 'failed'])(
  'retains an uncertain handoff with %s boot evidence',
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), 'mod-boot-unknown-'));
    roots.push(root);
    const i = { id: 'e'.repeat(64) } as ModInstallation;
    await createModLifetime(
      root,
      async () => 'idle',
      async () => bootA,
    ).markLaunch(i);
    if (mode === 'missing') {
      const path = join(root, i.id, 'launch.json');
      const marker = JSON.parse(await readFile(path, 'utf8'));
      delete marker.boot;
      await writeFile(path, JSON.stringify(marker));
    }
    const restarted = createModLifetime(
      root,
      async () => 'idle',
      async () => {
        if (mode === 'failed') throw new Error('Boot query unavailable');
        if (mode === 'unavailable') return undefined;
        if (mode === 'mismatched') return { kind: 'windows' as const, id: '133456789012345678' };
        return bootB;
      },
    );
    expect(await restarted.inspect(i)).toBe('unknown');
    expect(JSON.parse(await readFile(join(root, i.id, 'launch.json'), 'utf8')).phase).toBe('awaiting-engine');
  },
);
it('keeps a running game excluded even after a boot identity changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mod-boot-running-'));
  roots.push(root);
  const i = { id: 'f'.repeat(64) } as ModInstallation;
  await createModLifetime(
    root,
    async () => 'idle',
    async () => bootA,
  ).markLaunch(i);
  const restarted = createModLifetime(
    root,
    async () => 'running',
    async () => bootB,
  );
  expect(await restarted.inspect(i)).toBe('running');
  expect(JSON.parse(await readFile(join(root, i.id, 'launch.json'), 'utf8')).phase).toBe('observed-engine');
});
