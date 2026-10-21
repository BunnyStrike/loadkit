import { describe, expect, it } from 'vitest';
import type { ManagedGameInstall } from '../shared/game-install';
import { listJobs } from './jobs';

const job = (over: Partial<ManagedGameInstall>): ManagedGameInstall =>
  ({ id: 'j', store: 'gog', gameId: '1', name: 'Raw', state: 'downloading', installDir: '/x', progress: null, ...over });

describe('listJobs', () => {
  it('merges GOG then Epic, keys by store:gameId and titles via the lookup', () => {
    const out = listJobs(
      { list: () => [job({ id: 'a', gameId: '10' })] },
      { list: () => [job({ id: 'b', store: 'epic', gameId: 'Sugar', name: 'Sugar Raw' })] },
      key => key === 'gog:10' ? 'Witcher' : '');
    expect(out.map(j => [j.id, j.gameKey, j.title])).toEqual([['a', 'gog:10', 'Witcher'], ['b', 'epic:Sugar', 'Sugar Raw']]);
  });

  it('maps progress and the cancel/retry flags', () => {
    const [a, b, c, d] = listJobs({ list: () => [
      job({ id: 'a', state: 'downloading', progress: { writtenBytes: 5, totalBytes: 10, percent: 50 } }),
      job({ id: 'b', state: 'interrupted' }), job({ id: 'c', state: 'failed' }), job({ id: 'd', state: 'ready' }),
    ] }, { list: () => [] }, () => '');
    expect(a).toMatchObject({ percent: 50, writtenBytes: 5, totalBytes: 10, canCancel: true, canRetry: false });
    expect(b).toMatchObject({ canCancel: false, canRetry: true });
    expect(c).toMatchObject({ canRetry: true });
    expect(d).toMatchObject({ canCancel: false, canRetry: false });
    expect('percent' in b).toBe(false);
  });
});
