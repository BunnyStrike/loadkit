// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModLifetime } from './lifetime';
import type { ModInstallation } from './installation';
import { windowsProcessActivity, type Activity } from './activity';
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
it('retains exclusion after the Steam wrapper exits and through a service restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mod-lifetime-'));
  roots.push(root);
  let activity: Activity = 'idle';
  const i = { id: 'a'.repeat(64) } as ModInstallation;
  const first = createModLifetime(root, async () => activity);
  await first.markLaunch(i);
  expect(await first.inspect(i)).toBe('unknown');
  const restarted = createModLifetime(root, async () => activity);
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
  const lifetime = createModLifetime(root, async () => deferred ?? windowsProcessActivity(i, output));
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
  const lifetime = createModLifetime(root, async () => 'idle');
  const old = await lifetime.markLaunch(i),
    current = await lifetime.markLaunch(i);
  await lifetime.cancelLaunch(i, old);
  expect(await lifetime.inspect(i)).toBe('unknown');
  await lifetime.cancelLaunch(i, current);
  expect(await lifetime.inspect(i)).toBe('idle');
});
