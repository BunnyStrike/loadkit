// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fakeModFiles, FAKE_MOD_FILES } from './__fixtures__/fake-mod';
import { verifyNsisExtraction } from './unpack-nsis';

const REFUSAL = { ok: false, reason: "This mod's installer didn't unpack as expected." };
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
async function extracted(files: Record<string, string> = FAKE_MOD_FILES) {
  const root = await mkdtemp(join(tmpdir(), 'nsis-'));
  roots.push(root);
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), bytes);
  }
  return root;
}
it('accepts exactly the listed files', async () => {
  expect(await verifyNsisExtraction(await extracted(), fakeModFiles())).toEqual({ ok: true });
});
it('refuses a missing file', async () => {
  const rest = { ...FAKE_MOD_FILES };
  delete rest['fakemod/dlls/fake.dll'];
  expect(await verifyNsisExtraction(await extracted(rest), fakeModFiles())).toEqual(REFUSAL);
});
it('refuses an extra file, including one the installer script would have skipped', async () => {
  expect(await verifyNsisExtraction(await extracted({ ...FAKE_MOD_FILES, 'fakemod/extra.txt': 'x' }), fakeModFiles())).toEqual(REFUSAL);
});
it('refuses a file with the right size but different bytes, and one with the wrong size', async () => {
  expect(await verifyNsisExtraction(await extracted({ ...FAKE_MOD_FILES, 'fakemod/maps/start.bsp': 'map-bytez' }), fakeModFiles())).toEqual(REFUSAL);
  expect(await verifyNsisExtraction(await extracted({ ...FAKE_MOD_FILES, 'fakemod/maps/start.bsp': 'map' }), fakeModFiles())).toEqual(REFUSAL);
});
it('refuses a link, a folder where a file belongs, and files outside the expected set', async () => {
  const withLink = await extracted();
  await rm(join(withLink, 'fakemod/liblist.gam'));
  await symlink('/etc/hosts', join(withLink, 'fakemod/liblist.gam'));
  expect(await verifyNsisExtraction(withLink, fakeModFiles())).toEqual(REFUSAL);
  const folder = await extracted();
  await rm(join(folder, 'fakemod/maps/start.bsp'));
  await mkdir(join(folder, 'fakemod/maps/start.bsp'));
  expect(await verifyNsisExtraction(folder, fakeModFiles())).toEqual(REFUSAL);
});
it('respects maxFiles and maxBytes before reading anything', async () => {
  const root = await extracted();
  expect(await verifyNsisExtraction(root, fakeModFiles(), { maxFiles: 5, maxBytes: 1_000_000 })).toEqual({ ok: true });
  expect(await verifyNsisExtraction(root, fakeModFiles(), { maxFiles: 4, maxBytes: 1_000_000 })).toEqual(REFUSAL);
  expect(await verifyNsisExtraction(root, fakeModFiles(), { maxFiles: 5, maxBytes: 10 })).toEqual(REFUSAL);
});
it('refuses an empty or missing extraction', async () => {
  expect(await verifyNsisExtraction(await extracted({}), fakeModFiles())).toEqual(REFUSAL);
  expect(await verifyNsisExtraction(join(tmpdir(), 'does-not-exist-nsis'), fakeModFiles())).toEqual(REFUSAL);
});
