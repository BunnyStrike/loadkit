// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ModLedger } from './mod-ledger';
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
async function fixture() {
  const p = await mkdtemp(join(tmpdir(), 'mod-ledger-'));
  roots.push(p);
  return new ModLedger(p, 'a'.repeat(64));
}
it('verifies backup bytes on every read', async () => {
  const l = await fixture();
  const image = await l.put(Buffer.from('original'));
  expect((await l.bytes(image)).toString()).toBe('original');
  await writeFile(l.blobPath(image.sha256), 'corrupt');
  await expect(l.bytes(image)).rejects.toThrow(/backup/i);
});
it('does not interpret corrupt or missing recorded state as new history', async () => {
  const l = await fixture();
  expect((await l.read()).receipt).toBeNull();
  await l.save({ receipt: null, intent: null });
  await writeFile(l.statePath, '{');
  await expect(l.read()).rejects.toThrow();
  await rm(l.statePath);
  await expect(l.read()).rejects.toThrow(/missing/i);
});
