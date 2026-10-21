// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverModInstallations } from './discovery';
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-discovery-')));
  roots.push(root);
  const libraries = [join(root, 'Steam'), join(root, 'External drive')];
  for (const library of libraries) {
    await mkdir(join(library, 'steamapps/common/Half Life'), { recursive: true });
    await writeFile(
      join(library, 'steamapps/appmanifest_70.acf'),
      '"AppState" { "appid" "70" "installdir" "Half Life" }',
    );
  }
  await writeFile(
    join(libraries[0], 'steamapps/libraryfolders.vdf'),
    `"libraryfolders" { "0" { "path" ${JSON.stringify(libraries[0])} } "1" { "path" ${JSON.stringify(libraries[1])} } }`,
  );
  return libraries;
}
it('returns separate physical IDs for app 70 in multiple libraries, including spaces', async () => {
  const libraries = await fixture();
  const found = await discoverModInstallations(libraries[0]);
  expect(found).toHaveLength(2);
  expect(new Set(found.map((i) => i.id)).size).toBe(2);
  expect(found.map((i) => i.canonicalRoot)).toContain(join(libraries[1], 'steamapps/common/Half Life'));
});
it('reports unavailable rather than silently skipping a missing removable library', async () => {
  const libraries = await fixture();
  await rm(libraries[1], { recursive: true });
  await expect(discoverModInstallations(libraries[0])).rejects.toThrow();
});
it('rejects a corrupt app-70 manifest', async () => {
  const libraries = await fixture();
  await writeFile(join(libraries[1], 'steamapps/appmanifest_70.acf'), '{');
  await expect(discoverModInstallations(libraries[0])).rejects.toThrow();
});
