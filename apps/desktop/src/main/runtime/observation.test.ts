// @vitest-environment node
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { observeSteamRuntime } from './observation';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
it('observes selected Proton runtime metadata and refuses ambiguous or missing builds', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-observe-'))); dirs.push(root);
  const proton = join(root, 'proton'), data = join(root, 'data'), runtime = join(data, 'umu', 'steamrt3');
  await mkdir(proton); await mkdir(join(runtime, 'sniper_platform_0.20260901.1'), { recursive: true });
  await writeFile(join(proton, 'toolmanifest.vdf'), '"manifest" { "require_tool_appid" "1628350" }');
  const versions = join(runtime, 'VERSIONS.txt'); await writeFile(versions, '#Name\tVersion\nsniper\t0.20260901.1\tbuild\n');
  const first = await observeSteamRuntime(proton, data);
  expect(first).toMatchObject({ status: 'known', metadata: { variant: 'sniper', version: '0.20260901.1' } });
  await writeFile(versions, 'sniper\t0.20260901.1\tdifferent build\n');
  expect(await observeSteamRuntime(proton, data)).not.toEqual(first);
  await mkdir(join(runtime, 'sniper_platform_0.20260902.1'));
  expect(await observeSteamRuntime(proton, data)).toEqual({ id: 'steam-runtime', status: 'unknown' });
  await rm(versions);
  expect(await observeSteamRuntime(proton, data)).toEqual({ id: 'steam-runtime', status: 'unknown' });
});
