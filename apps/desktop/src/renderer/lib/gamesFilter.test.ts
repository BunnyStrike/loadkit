import { describe, it, expect } from 'vitest';
import type { GameLibraryEntry, GameStatus } from '@shared/types';
import { libraryGameKey } from '@shared/types';
import { applyGamesFilter, DEFAULT_GAMES_FILTER, isFilterActive, type GamesFilter } from './gamesFilter';

const installed = (name: string, store: 'steam' | 'epic' = 'steam', extra: Record<string, unknown> = {}, lastPlayedAt?: string): GameLibraryEntry => ({
  installed: { appId: name, name, installDir: '/g', store, lastPlayedAt },
  game: null, applicableRecipes: [], ...extra,
}) as GameLibraryEntry;
const owned = (name: string, lastPlayedAt?: string, extra: Record<string, unknown> = {}): GameLibraryEntry => ({
  installed: null, owned: { appId: name, name, store: 'steam', lastPlayedAt }, game: null, applicableRecipes: [], ...extra,
}) as GameLibraryEntry;
const f = (over: Partial<GamesFilter>): GamesFilter => ({ ...DEFAULT_GAMES_FILTER, sort: 'name', ...over });
const names = (rows: GameLibraryEntry[]) => rows.map((r) => (r.installed ?? r.owned).name);
const status = (over: Partial<GameStatus>): GameStatus => ({ needsRepair: false, updateReady: false, unappliedFixes: 0, ...over });

describe('applyGamesFilter', () => {
  const rows = [installed('B'), owned('A'), installed('C', 'epic')];
  it('status installed / not-installed', () => {
    expect(names(applyGamesFilter(rows, f({ status: 'installed' }), {}, {}))).toEqual(['B', 'C']);
    expect(names(applyGamesFilter(rows, f({ status: 'not-installed' }), {}, {}))).toEqual(['A']);
  });
  it('has-fixes keeps only entries with unapplied fixes', () => {
    const statuses = { [libraryGameKey(rows[0])]: status({ unappliedFixes: 2 }), [libraryGameKey(rows[2])]: status({}) };
    expect(names(applyGamesFilter(rows, f({ status: 'has-fixes' }), statuses, {}))).toEqual(['B']);
  });
  it('store filter', () => {
    expect(names(applyGamesFilter(rows, f({ store: 'epic' }), {}, {}))).toEqual(['C']);
  });
  it('platform filters', () => {
    const p = [
      installed('Mac', 'steam', { storeMetadata: { platforms: ['macos', 'windows'] } }),
      installed('Win', 'steam', { storeMetadata: { platforms: ['windows'] } }),
      installed('Mystery'),
    ];
    expect(names(applyGamesFilter(p, f({ platform: 'mac' }), {}, {}))).toEqual(['Mac']);
    expect(names(applyGamesFilter(p, f({ platform: 'windows' }), {}, {}))).toEqual(['Mac', 'Win']);
    expect(names(applyGamesFilter(p, f({ platform: 'linux' }), {}, {}))).toEqual([]);
    expect(names(applyGamesFilter(p, f({ platform: 'unknown' }), {}, {}))).toEqual(['Mystery']);
  });
  it('sorts by name, locale-aware ascending', () => {
    const p = [installed('émile'), installed('Zed'), installed('apple')];
    expect(names(applyGamesFilter(p, f({}), {}, {}))).toEqual(['apple', 'émile', 'Zed']);
  });
  it('sorts last-played by recents, then store lastPlayedAt, missing last', () => {
    const p = [installed('Never'), owned('Steam', '2026-01-01T00:00:00Z'), installed('Recent'), installed('Old')];
    const recents = { [libraryGameKey(p[2])]: '2026-06-01T00:00:00Z', [libraryGameKey(p[3])]: '2025-01-01T00:00:00Z' };
    expect(names(applyGamesFilter(p, f({ sort: 'last-played' }), {}, recents))).toEqual(['Recent', 'Steam', 'Old', 'Never']);
  });
  it('does not mutate its input', () => {
    const copy = [...rows];
    applyGamesFilter(rows, f({ sort: 'name' }), {}, {});
    expect(rows).toEqual(copy);
  });
});

describe('isFilterActive', () => {
  it('is false for the default and true for any narrowing', () => {
    expect(isFilterActive(DEFAULT_GAMES_FILTER)).toBe(false);
    expect(isFilterActive({ ...DEFAULT_GAMES_FILTER, sort: 'name' })).toBe(false);
    expect(isFilterActive({ ...DEFAULT_GAMES_FILTER, store: 'gog' })).toBe(true);
    expect(isFilterActive({ ...DEFAULT_GAMES_FILTER, status: 'installed' })).toBe(true);
  });
});
