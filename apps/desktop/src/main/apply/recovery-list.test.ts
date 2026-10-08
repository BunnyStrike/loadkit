import { expect, it, vi } from 'vitest';
import { listRecipeRecovery } from './recovery-list';
import type { JournalRecord } from './types';
const record = (gameKey: string): JournalRecord => ({ recipeId: 'fix', gameKey, appliedAt: '2026-10-08', stepsHash: 'secret-hash', changes: [], backups: [{ path: '/private/secret', base64: 'hidden' }] });
it('lists only current installation metadata and never exposes backup content or another account installation', async () => {
  const assertCurrent = vi.fn();
  const rows = await listRecipeRecovery('gog:123', {
    installed: async () => [{ store: 'gog', appId: '123', name: 'Game', installDir: '/games/a' }],
    withAccess: async (_key, read) => read({ journalKey: 'gog:123:installation:mine', assertCurrent, beforeWrite: async () => {} }),
    records: () => [record('gog:123:installation:mine'), record('gog:123:installation:other'), record('steam:123')],
  });
  expect(rows).toEqual([{ recipeId: 'fix', appliedAt: '2026-10-08', recoveryNeeded: false }]);
  expect(assertCurrent).toHaveBeenCalledTimes(2);
});
it('refuses unconfirmed installs, account access failures and malformed history instead of inventing no backups', async () => {
  const records = vi.fn(() => [record('gog:123')]);
  const access = vi.fn(async () => { throw new Error('account changed'); });
  const deps = { installed: async () => [], withAccess: access, records };
  await expect(listRecipeRecovery('gog:123', deps)).rejects.toThrow('confirmed'); expect(access).not.toHaveBeenCalled();
  const installed = async () => [{ store: 'gog' as const, appId: '123', name: 'Game', installDir: '/games/a' }];
  await expect(listRecipeRecovery('gog:123', { ...deps, installed })).rejects.toThrow('account changed'); expect(records).not.toHaveBeenCalled();
  await expect(listRecipeRecovery('gog:123', { installed, withAccess: async (_key, read) => read(), records: () => ({}) as never })).rejects.toThrow('history');
});
