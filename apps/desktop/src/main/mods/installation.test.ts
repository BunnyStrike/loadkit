// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, rename, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectModInstallation, revalidateInstallation, checkedTarget } from './installation';
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-install-')));
  roots.push(root);
  const dir = join(root, 'steamapps', 'common', 'Half Life');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(root, 'steamapps', 'appmanifest_70.acf'),
    '"AppState" { "appid" "70" "installdir" "Half Life" "buildid" "123" }',
  );
  return { root, dir };
}
it('binds app 70 to its actual external library and rejects a replaced folder', async () => {
  const { root, dir } = await fixture();
  const i = await inspectModInstallation({
    appId: '70',
    store: 'steam',
    name: 'Half-Life',
    libraryPath: root,
    installDir: dir,
  });
  expect(i.canonicalRoot).toBe(dir);
  expect(i.buildId).toBe('123');
  await revalidateInstallation(i);
  await rename(dir, dir + '-old');
  await mkdir(dir);
  await expect(revalidateInstallation(i)).rejects.toThrow(/changed/i);
});
it('rejects mismatched manifests and symlink targets', async () => {
  const { root, dir } = await fixture();
  const i = await inspectModInstallation({
    appId: '70',
    store: 'steam',
    name: 'Half-Life',
    libraryPath: root,
    installDir: dir,
  });
  await symlink(root, join(dir, 'Hunger'));
  await expect(checkedTarget(i, 'Hunger/file')).rejects.toThrow();
  await writeFile(
    join(root, 'steamapps', 'appmanifest_70.acf'),
    '"AppState" { "appid" "71" "installdir" "Half Life" }',
  );
  await expect(revalidateInstallation(i)).rejects.toThrow();
});
it('rejects traversal and allows a new contained mod file', async () => {
  const { root, dir } = await fixture();
  const i = await inspectModInstallation({
    appId: '70',
    store: 'steam',
    name: 'Half-Life',
    libraryPath: root,
    installDir: dir,
  });
  await expect(checkedTarget(i, '../outside')).rejects.toThrow();
  expect(await checkedTarget(i, 'Hunger/maps/test.bsp')).toBe(join(dir, 'Hunger/maps/test.bsp'));
});
