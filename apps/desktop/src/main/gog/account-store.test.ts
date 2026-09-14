// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { createGogAccountStore } from './account-store';
const dirs: string[] = [];
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString(value: string) { const c = createCipheriv('aes-256-cbc', Buffer.alloc(32, 5), Buffer.alloc(16, 4)); return Buffer.concat([c.update(value), c.final()]); },
  decryptString(value: Buffer) { const c = createDecipheriv('aes-256-cbc', Buffer.alloc(32, 5), Buffer.alloc(16, 4)); return Buffer.concat([c.update(value), c.final()]).toString(); },
};
const record = { owner: 'loadkit-user', sessionHash: 'a'.repeat(64), credentials: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', userId: '7', expiresAt: 12345 }, username: 'Fixture', games: [{ appId: '123', name: 'Game' }], lastSyncedAt: null, status: 'never' as const };
function setup() { const dir = mkdtempSync(join(tmpdir(), 'gog-store-')); dirs.push(dir); return join(dir, 'gog.bin'); }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
it('persists an encrypted, owner-only record and reloads it after restart', () => {
  const path = setup();
  createGogAccountStore(path, encryption).write(record);
  expect(readFileSync(path).toString()).not.toContain('fixture-refresh');
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(createGogAccountStore(path, encryption).read()).toEqual(record);
  createGogAccountStore(path, encryption).clear();
  expect(createGogAccountStore(path, encryption).read()).toBeNull();
});
it('refuses unavailable and basic_text encryption instead of pretending to connect', () => {
  for (const crypto of [{ ...encryption, isEncryptionAvailable: () => false }, { ...encryption, getSelectedStorageBackend: () => 'basic_text' }]) {
    const store = createGogAccountStore(setup(), crypto);
    expect(store.available()).toBe(false);
    expect(() => store.write(record)).toThrow(/Secure account storage/);
  }
});
it('reports failed writes and strips unrecognized stored fields', () => {
  const path = setup();
  const store = createGogAccountStore(path, encryption);
  store.write({ ...record, accidental: 'private' } as typeof record);
  expect(store.read()).not.toHaveProperty('accidental');
  rmSync(path);
  rmSync(join(path, '..'), { recursive: true });
  expect(() => store.write(record)).toThrow(/Secure account storage/);
});
