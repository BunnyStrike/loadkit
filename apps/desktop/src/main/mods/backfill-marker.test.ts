// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackfillMarker } from './backfill-marker';

const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
const dir = async () => {
  const d = await mkdtemp(join(tmpdir(), 'backfill-marker-'));
  roots.push(d);
  return d;
};

it('starts empty when there is no file, and remembers owners across restarts', async () => {
  const d = await dir();
  const path = join(d, 'loadkit', 'marker.json');
  const warnings: string[] = [];
  const first = createBackfillMarker(path, m => warnings.push(m));
  expect(first.done('userA')).toBe(false);
  first.mark('userA');
  first.mark('userB');
  expect(first.done('userA')).toBe(true);
  const second = createBackfillMarker(path, m => warnings.push(m));
  expect([second.done('userA'), second.done('userB'), second.done('userC')]).toEqual([true, true, false]);
  expect(await readdir(join(d, 'loadkit'))).toEqual(['marker.json']); // no temp file left behind
  expect(warnings).toEqual([]);
});

it('treats a present but corrupt marker as done for everyone, logs it, and leaves the file alone', async () => {
  const d = await dir();
  const path = join(d, 'marker.json');
  for (const junk of ['{"half":', '', '{"a":1}', '[1,2]', '\u0000\u0000']) {
    await writeFile(path, junk);
    const warnings: string[] = [];
    const marker = createBackfillMarker(path, m => warnings.push(m));
    expect(marker.done('userA'), junk).toBe(true);
    expect(marker.done('someone-new'), junk).toBe(true);
    marker.mark('userZ');
    expect(await readFile(path, 'utf8')).toBe(junk);
    expect(warnings.length, junk).toBe(1);
  }
});

it('treats an unreadable marker (not merely absent) as done too', async () => {
  const d = await dir();
  await mkdir(join(d, 'marker.json')); // a folder where the file should be: EISDIR, not ENOENT
  const warnings: string[] = [];
  expect(createBackfillMarker(join(d, 'marker.json'), m => warnings.push(m)).done('userA')).toBe(true);
  expect(warnings.length).toBe(1);
});

it('logs a failed write, and does not repeat the backfill for the rest of this run', async () => {
  const d = await dir();
  await mkdir(join(d, `marker.json.${process.pid}.tmp`)); // the temp file cannot be created
  const warnings: string[] = [];
  const marker = createBackfillMarker(join(d, 'marker.json'), m => warnings.push(m));
  expect(marker.done('userA')).toBe(false);
  marker.mark('userA');
  expect(warnings.length).toBe(1);
  expect(marker.done('userA')).toBe(true);
});
