import { describe, expect, it } from 'vitest';
import { addManualGame, readManualGames, removeManualGame } from './manual-games-store';
import type { ManualGame } from '../shared/types';

function fakeFs(opts: { throwOnWrite?: boolean } = {}) {
  const files = new Map<string, Buffer>();
  return {
    files,
    readFileSync: (p: string) => { const b = files.get(p); if (!b) throw new Error('ENOENT'); return b; },
    writeFileSync: (p: string, b: Buffer) => {
      if (opts.throwOnWrite) throw new Error('EACCES');
      files.set(p, b);
    },
    existsSync: (p: string) => files.has(p),
    rmSync: (p: string) => void files.delete(p),
  };
}

const game = (id: string, name = 'My Game'): ManualGame => ({ id, name, exec: `/usr/bin/${id}` });

describe('manual-games-store', () => {
  it('round-trips one record through add -> read', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    addManualGame(deps, game('g1'));
    expect(readManualGames(deps)).toEqual([game('g1')]);
  });

  it('keeps two adds distinct', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    addManualGame(deps, game('g1'));
    addManualGame(deps, game('g2'));
    const games = readManualGames(deps);
    expect(games).toHaveLength(2);
    expect(games.map((g) => g.id)).toEqual(['g1', 'g2']);
  });

  it('remove drops only the matching record', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    addManualGame(deps, game('g1'));
    addManualGame(deps, game('g2'));
    removeManualGame(deps, 'g1');
    expect(readManualGames(deps).map((g) => g.id)).toEqual(['g2']);
  });

  it('returns [] for a fresh dir with no file yet', () => {
    const deps = { userDataDir: '/u', fs: fakeFs() };
    expect(readManualGames(deps)).toEqual([]);
  });

  it('returns [] (never throws) on corrupt JSON on disk', () => {
    const fs = fakeFs();
    fs.files.set('/u/loadkit/manual-games.json', Buffer.from('{ not json'));
    const deps = { userDataDir: '/u', fs };
    expect(readManualGames(deps)).toEqual([]);
  });

  it('swallows a write error instead of throwing', () => {
    const deps = { userDataDir: '/u', fs: fakeFs({ throwOnWrite: true }) };
    expect(() => addManualGame(deps, game('g1'))).not.toThrow();
    // Nothing was persisted since the write failed, but read still fails soft to [].
    expect(readManualGames(deps)).toEqual([]);
  });
});
