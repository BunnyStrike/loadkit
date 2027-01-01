// @vitest-environment node
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { findCommunityFix, findUmuId } from './community-fixes';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const CSV = [
  'TITLE,STORE,CODENAME,UMU_ID,COMMON ACRONYM (Optional),NOTE (Optional),EXE_STRINGS (Optional)',
  'Borderlands 3,egs,Catnip,umu-397540,bl3,,',
  '"Warhammer, ""Gold""",gog,1207658883,umu-61500,,"a, b",',
  'No script,gog,77,umu-77,,,',
  'Bad id,gog,88,../../evil,,,',
  'Generic,gog,99,umu-default,,,',
].join('\r\n');
async function proton(csv: string | null = CSV) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'loadkit-fixes-'))); dirs.push(root);
  for (const store of ['egs', 'gog', 'steam']) await mkdir(join(root, 'protonfixes', `gamefixes-${store}`), { recursive: true });
  if (csv !== null) await writeFile(join(root, 'protonfixes', 'umu-database.csv'), csv);
  await writeFile(join(root, 'protonfixes', 'gamefixes-egs', 'umu-397540.py'), '');
  await writeFile(join(root, 'protonfixes', 'gamefixes-steam', '61500.py'), '');
  await symlink('../gamefixes-steam/61500.py', join(root, 'protonfixes', 'gamefixes-gog', 'umu-61500.py'));
  return root;
}

it('finds an Epic game by app name and a GOG game by product id, following linked fixes', async () => {
  const root = await proton();
  expect(await findCommunityFix(root, 'epic', 'Catnip')).toEqual({ umuId: 'umu-397540', hasFix: true });
  expect(await findCommunityFix(root, 'gog', '1207658883')).toEqual({ umuId: 'umu-61500', hasFix: true });
  expect(await findCommunityFix(root, 'gog', '77')).toEqual({ umuId: 'umu-77', hasFix: false });
});

it('never matches another store, an unknown game or an unusable id', async () => {
  expect(findUmuId(CSV, 'gog', 'Catnip')).toBeUndefined();
  expect(findUmuId(CSV, 'egs', 'catnip')).toBe('umu-397540');
  for (const id of ['1', '88', '99', '']) expect(findUmuId(CSV, 'gog', id)).toBeUndefined();
});

it('answers nothing, without failing, when the Proton build has no usable database', async () => {
  expect(await findCommunityFix(await proton(null), 'gog', '77')).toBeUndefined();
  expect(await findCommunityFix(await proton('not,a\n"database'), 'gog', '77')).toBeUndefined();
  expect(await findCommunityFix('/does/not/exist', 'epic', 'Catnip')).toBeUndefined();
});
