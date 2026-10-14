// @vitest-environment node
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { saveFingerprint } from './save-fingerprint';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

it('is zero files for a missing folder and changes when a save is written or touched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lk-fp-')); dirs.push(dir);
  const saves = join(dir, 'Saves');
  expect(await saveFingerprint(saves)).toEqual({ files: 0, fingerprint: '0:0:0' });
  await mkdir(join(saves, 'slot'), { recursive: true });
  await writeFile(join(saves, 'slot', 'a.sav'), 'one');
  await utimes(join(saves, 'slot', 'a.sav'), 1000, 1000);
  const first = await saveFingerprint(saves);
  expect(first.files).toBe(1);
  expect(await saveFingerprint(saves)).toEqual(first);
  await utimes(join(saves, 'slot', 'a.sav'), 2000, 2000);
  expect((await saveFingerprint(saves)).fingerprint).not.toBe(first.fingerprint);
});
