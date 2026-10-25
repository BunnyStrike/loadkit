import { expect, it } from 'vitest';
import type { GameLibraryEntry } from '@shared/types';
import { STORE_LABEL, gameArt } from './gameDisplay';

it('draws a mod from the art main chose for it, not from a game catalog row', () => {
  const entry = {
    installed: null, owned: { appId: 'they-hunger', name: 'They Hunger', store: 'mod' }, game: null, applicableRecipes: [],
    storeMetadata: { cover: 'https://store.example/ignored.jpg' },
    mod: { inLibrary: true, halfLifeInstalled: true, catalogState: 'listed', art: { 'cover-2:3': { url: 'https://mods.example/cover.jpg' } } },
  } as GameLibraryEntry;
  expect(gameArt(entry)).toEqual({ 'cover-2:3': { url: 'https://mods.example/cover.jpg' } });
});
it('still draws a game from its catalog art with the store cover as the fallback', () => {
  const entry = {
    installed: { appId: '1', name: 'G', installDir: '/g', store: 'steam' }, applicableRecipes: [], storeMetadata: { cover: 'https://s/c.jpg' },
    game: { id: 'g', name: 'G', art: { 'hero-wide': { url: 'https://c/h.jpg' } }, recipes: [] },
  } as GameLibraryEntry;
  expect(gameArt(entry)).toEqual({ 'cover-2:3': { url: 'https://s/c.jpg' }, 'hero-wide': { url: 'https://c/h.jpg' } });
});
it('has a label for every store, mods included', () => {
  expect(STORE_LABEL.mod).toBe('Mod');
});
