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
const status = (over: Partial<GameStatus>): GameStatus => ({ needsRepair: false, updateReady: false, unappliedFixes: 0, unappliedFixIds: [], ...over });

const mod = (name: string, installedHere = true): GameLibraryEntry => (installedHere
  ? { installed: { appId: name, name, installDir: '/g', store: 'mod' }, game: null, applicableRecipes: [] }
  : { installed: null, owned: { appId: name, name, store: 'mod' }, game: null, applicableRecipes: [] }) as GameLibraryEntry;

describe('the Show filter (games and mods)', () => {
  const rows = [installed('Half-Life'), mod('They Hunger'), mod('Poke646', false), owned('Portal')];
  it('defaults to All and is a filter like the others, so Clear filters resets it', () => {
    expect(DEFAULT_GAMES_FILTER.kind).toBe('all');
    expect(isFilterActive(f({ kind: 'mods' }))).toBe(true);
    expect(isFilterActive(f({ kind: 'games' }))).toBe(true);
    expect(isFilterActive(f({ kind: 'all' }))).toBe(false);
  });
  it('All lists games and mods together', () => {
    expect(names(applyGamesFilter(rows, f({ kind: 'all' }), {}, {}, new Set()))).toEqual(['Half-Life', 'Poke646', 'Portal', 'They Hunger']);
  });
  it('Mods lists only mods, installed here or not', () => {
    expect(names(applyGamesFilter(rows, f({ kind: 'mods' }), {}, {}, new Set()))).toEqual(['Poke646', 'They Hunger']);
  });
  it('Games hides every mod', () => {
    expect(names(applyGamesFilter(rows, f({ kind: 'games' }), {}, {}, new Set()))).toEqual(['Half-Life', 'Portal']);
  });
  it('combines with the other filters', () => {
    expect(names(applyGamesFilter(rows, f({ kind: 'mods', status: 'not-installed' }), {}, {}, new Set()))).toEqual(['Poke646']);
  });
});

describe('applyGamesFilter', () => {
  const rows = [installed('B'), owned('A'), installed('C', 'epic')];
  it('status installed / not-installed', () => {
    expect(names(applyGamesFilter(rows, f({ status: 'installed' }), {}, {}, new Set()))).toEqual(['B', 'C']);
    expect(names(applyGamesFilter(rows, f({ status: 'not-installed' }), {}, {}, new Set()))).toEqual(['A']);
  });
  it('has-fixes keeps only entries with unapplied fixes', () => {
    const statuses = { [libraryGameKey(rows[0])]: status({ unappliedFixes: 2 }), [libraryGameKey(rows[2])]: status({}) };
    expect(names(applyGamesFilter(rows, f({ status: 'has-fixes' }), statuses, {}, new Set()))).toEqual(['B']);
  });
  it('pinned keeps only pinned keys', () => {
    const pinned = new Set([libraryGameKey(rows[1]), libraryGameKey(rows[2])]);
    expect(names(applyGamesFilter(rows, f({ status: 'pinned' }), {}, {}, pinned))).toEqual(['A', 'C']);
    expect(names(applyGamesFilter(rows, f({ status: 'pinned' }), {}, {}, new Set()))).toEqual([]);
  });
  it('store filter', () => {
    expect(names(applyGamesFilter(rows, f({ store: 'epic' }), {}, {}, new Set()))).toEqual(['C']);
  });
  it('platform filters', () => {
    const p = [
      installed('Mac', 'steam', { storeMetadata: { platforms: ['macos', 'windows'] } }),
      installed('Win', 'steam', { storeMetadata: { platforms: ['windows'] } }),
      installed('Mystery'),
    ];
    expect(names(applyGamesFilter(p, f({ platform: 'mac' }), {}, {}, new Set()))).toEqual(['Mac']);
    expect(names(applyGamesFilter(p, f({ platform: 'windows' }), {}, {}, new Set()))).toEqual(['Mac', 'Win']);
    expect(names(applyGamesFilter(p, f({ platform: 'linux' }), {}, {}, new Set()))).toEqual([]);
    expect(names(applyGamesFilter(p, f({ platform: 'unknown' }), {}, {}, new Set()))).toEqual(['Mystery']);
  });
  it('sorts by name, locale-aware ascending', () => {
    const p = [installed('émile'), installed('Zed'), installed('apple')];
    expect(names(applyGamesFilter(p, f({}), {}, {}, new Set()))).toEqual(['apple', 'émile', 'Zed']);
  });
  it('sorts last-played by recents, then store lastPlayedAt, missing last', () => {
    const p = [installed('Never'), owned('Steam', '2026-01-01T00:00:00Z'), installed('Recent'), installed('Old')];
    const recents = { [libraryGameKey(p[2])]: '2026-06-01T00:00:00Z', [libraryGameKey(p[3])]: '2025-01-01T00:00:00Z' };
    expect(names(applyGamesFilter(p, f({ sort: 'last-played' }), {}, recents, new Set()))).toEqual(['Recent', 'Steam', 'Old', 'Never']);
  });
  it('does not mutate its input', () => {
    const copy = [...rows];
    applyGamesFilter(rows, f({ sort: 'name' }), {}, {}, new Set());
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
