import { describe, expect, it, vi } from 'vitest';
import { MAX_GAME_RECENTS, readGameRecents, recordGamePlayed, type GameRecentsDeps } from './game-recents';

function memory(initial?: string): GameRecentsDeps & { data: string | undefined } {
  const store = { data: initial } as { data: string | undefined };
  return Object.assign(store, {
    readFile: () => { if (store.data === undefined) throw new Error('ENOENT'); return store.data; },
    writeFile: (_p: string, d: string) => { store.data = d; },
  });
}

describe('game recents', () => {
  it('reads nothing from a missing or corrupt file, and drops malformed rows', () => {
    expect(readGameRecents('/x', memory())).toEqual([]);
    expect(readGameRecents('/x', memory('{')).length).toBe(0);
    expect(readGameRecents('/x', memory('[{"key":"steam:1","at":"nope"},{"key":"","at":"2026-09-20T00:00:00Z"},{"key":"steam:2","at":"2026-09-20T00:00:00Z"}]')))
      .toEqual([{ key: 'steam:2', at: '2026-09-20T00:00:00Z' }]);
  });

  it('puts the latest launch first and keeps one entry per game', () => {
    const m = memory();
    recordGamePlayed('/x', 'steam:1', '2026-09-20T10:00:00Z', m);
    recordGamePlayed('/x', 'epic:abc', '2026-09-21T10:00:00Z', m);
    recordGamePlayed('/x', 'steam:1', '2026-09-22T10:00:00Z', m);
    expect(readGameRecents('/x', m)).toEqual([
      { key: 'steam:1', at: '2026-09-22T10:00:00Z' },
      { key: 'epic:abc', at: '2026-09-21T10:00:00Z' },
    ]);
  });

  it('is bounded', () => {
    const m = memory();
    for (let i = 0; i < MAX_GAME_RECENTS + 5; i += 1) recordGamePlayed('/x', `steam:${i}`, '2026-09-20T10:00:00Z', m);
    expect(readGameRecents('/x', m)).toHaveLength(MAX_GAME_RECENTS);
  });

  it('never throws on a failed write', () => {
    const m = memory();
    m.writeFile = () => { throw new Error('EACCES'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => recordGamePlayed('/x', 'steam:1', '2026-09-20T10:00:00Z', m)).not.toThrow();
    warn.mockRestore();
  });
});
