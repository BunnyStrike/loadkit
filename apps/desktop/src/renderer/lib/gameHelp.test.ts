import { describe, it, expect } from 'vitest';
import type { GameLibraryEntry, RecipeEntry, GameCatalogStatus } from '@shared/types';
import { fixCount, helpBadge, helpWithGames } from './gameHelp';

const r = (id: string, category = 'fix'): RecipeEntry =>
  ({ id, title: id, category, riskClass: 'standard', steps: [], appliesTo: [], provenance: [], verifiedOn: [] } as RecipeEntry);
const verified = { mode: 'verified' } as GameCatalogStatus;
const readOnly = { mode: 'read-only' } as GameCatalogStatus;
const installed = (appId: string, recipes: RecipeEntry[], catalogStatus?: GameCatalogStatus): GameLibraryEntry => ({
  installed: { appId, name: `Game ${appId}`, installDir: `/g/${appId}`, store: 'steam' },
  game: { id: appId, name: `Game ${appId}`, art: {}, recipes }, applicableRecipes: recipes, catalogStatus,
} as GameLibraryEntry);
const owned = (appId: string, recipes: RecipeEntry[]): GameLibraryEntry => ({
  installed: null, owned: { appId, name: `Owned ${appId}`, store: 'gog' },
  game: { id: appId, name: `Owned ${appId}`, art: {}, recipes }, applicableRecipes: recipes,
} as unknown as GameLibraryEntry);

describe('fixCount', () => {
  it('is the applicable-recipe count the Games grid shows', () => {
    expect(fixCount(installed('1', [r('a'), r('b')]))).toBe(2);
    expect(fixCount(installed('1', []))).toBe(0);
  });
});

describe('helpBadge', () => {
  it('names the biggest category, singular or plural', () => {
    expect(helpBadge(installed('1', [r('a'), r('b')]))).toBe('2 FIXES');
    expect(helpBadge(installed('1', [r('a', 'patch')]))).toBe('1 PATCH');
    expect(helpBadge(installed('1', [r('a', 'mod'), r('b', 'mod'), r('c', 'fix')]))).toBe('3 MODS');
    expect(helpBadge(installed('1', []))).toBeNull();
  });
  it.each(['constructor', 'toString', '__proto__'])('a prototype-named wire category (%s) is worded as a fix, never "undefined"', (cat) => {
    expect(helpBadge(installed('1', [r('a', cat), r('b', cat)]))).toBe('2 FIXES');
  });
  it('an unknown category still counts, worded as fixes', () => {
    expect(helpBadge(installed('1', [r('a', 'shader')]))).toBe('1 FIX');
  });
});

describe('helpWithGames', () => {
  it('keeps games with recipes: installed first, then most recipes first', () => {
    const lib = [owned('o', [r('a'), r('b'), r('c')]), installed('i1', [r('a')]), installed('i2', [r('a'), r('b')]), installed('none', [])];
    expect(helpWithGames(lib).map((e) => (e.installed ?? (e as any).owned).appId)).toEqual(['i2', 'i1', 'o']);
  });
  it('caps the shelf', () => {
    const lib = Array.from({ length: 20 }, (_, i) => installed(String(i), [r('a')]));
    expect(helpWithGames(lib)).toHaveLength(12);
    expect(helpWithGames(lib, 3)).toHaveLength(3);
  });
  // Review Focus 3: never show counts Loadkit can't act on.
  it('is empty when the catalog is read-only, even with recipe rows present', () => {
    expect(helpWithGames([installed('1', [r('a')], readOnly)])).toEqual([]);
    expect(helpWithGames([installed('1', [r('a')], verified)])).toHaveLength(1);
  });
});
