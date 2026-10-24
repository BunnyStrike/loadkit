// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { launchQualifiedMod } from './launch';
import { inspectModInstallation } from './installation';
import { digest } from '../apply/mod-files';
const HUNGER_ARGS = ['-game', 'Hunger'];
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
it('uses the selected engine, separate -game argument and cwd; changed engine never spawns', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-launch-')));
  roots.push(root);
  const game = join(root, 'steamapps/common/Half Life');
  await mkdir(game, { recursive: true });
  await writeFile(
    join(root, 'steamapps/appmanifest_70.acf'),
    '"AppState" { "appid" "70" "installdir" "Half Life" }',
  );
  await writeFile(join(game, 'hl.exe'), 'fixture');
  const install = await inspectModInstallation({
    store: 'steam',
    appId: '70',
    name: 'Half-Life',
    installDir: game,
    libraryPath: root,
  });
  const spawn = vi.fn(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('spawn'));
    return child as ChildProcess;
  });
  const route = {
    supported: true as const,
    kind: 'windows-goldsrc' as const,
    evidenceId: 'fixture',
    engineSha256: digest(Buffer.from('fixture')),
  };
  expect(await launchQualifiedMod(install, route, { platform: 'win32', spawn, launchArgs: HUNGER_ARGS })).toEqual({ ok: true });
  expect(spawn).toHaveBeenCalledWith(join(game, 'hl.exe'), ['-game', 'Hunger'], {
    cwd: game,
    shell: false,
    stdio: 'ignore',
  });
  const failed = await launchQualifiedMod(install, route, {
    platform: 'win32',
    launchArgs: HUNGER_ARGS,
    spawn: () => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('error', new Error('no spawn')));
      return child as ChildProcess;
    },
  });
  expect(failed).toMatchObject({ ok: false, notStarted: true });
  await writeFile(join(game, 'hl.exe'), 'changed');
  expect((await launchQualifiedMod(install, route, { platform: 'win32', spawn, launchArgs: HUNGER_ARGS })).ok).toBe(false);
  expect(spawn).toHaveBeenCalledOnce();
  expect((await launchQualifiedMod(install, route, { platform: 'linux', spawn, launchArgs: HUNGER_ARGS })).ok).toBe(false);
});

it('starts a mod with the arguments its own release gives, not a fixed folder', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-launch-')));
  roots.push(root);
  const game = join(root, 'steamapps/common/Half Life');
  await mkdir(game, { recursive: true });
  await writeFile(join(root, 'steamapps/appmanifest_70.acf'), '"AppState" { "appid" "70" "installdir" "Half Life" }');
  await writeFile(join(game, 'hl.exe'), 'fixture');
  const install = await inspectModInstallation({ store: 'steam', appId: '70', name: 'Half-Life', installDir: game, libraryPath: root });
  const spawn = vi.fn(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('spawn'));
    return child as ChildProcess;
  });
  const route = { supported: true as const, kind: 'windows-goldsrc' as const, evidenceId: 'fixture', engineSha256: digest(Buffer.from('fixture')) };
  await launchQualifiedMod(install, route, { platform: 'win32', spawn, launchArgs: ['-game', 'fakemod', '-console'] });
  expect(spawn).toHaveBeenCalledWith(join(game, 'hl.exe'), ['-game', 'fakemod', '-console'], { cwd: game, shell: false, stdio: 'ignore' });
});
