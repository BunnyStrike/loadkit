import { describe, expect, it } from 'vitest';
import type { GameLibraryEntry, LibraryModInfo } from '@shared/types';
import { MOD_BADGE, isModEntry, modTileState } from './modTile';

const info = (over: Partial<LibraryModInfo> = {}): LibraryModInfo => ({ inLibrary: true, halfLifeInstalled: true, catalogState: 'listed', art: {}, ...over });
const here = (mod = info()): GameLibraryEntry => ({
  installed: { appId: 'they-hunger', name: 'They Hunger', installDir: '/hl', store: 'mod' }, game: null, applicableRecipes: [], mod,
});
const elsewhere = (mod = info()): GameLibraryEntry => ({
  installed: null, owned: { appId: 'they-hunger', name: 'They Hunger', store: 'mod' }, game: null, applicableRecipes: [], mod,
});

describe('modTileState', () => {
  it('knows a mod from a game', () => {
    expect(isModEntry(here())).toBe(true);
    expect(isModEntry(elsewhere())).toBe(true);
    expect(isModEntry({ installed: { appId: '70', name: 'Half-Life', installDir: '/hl', store: 'steam' }, game: null, applicableRecipes: [] })).toBe(false);
  });
  it('labels every mod "Mod · Half-Life"', () => {
    expect(MOD_BADGE).toBe('Mod · Half-Life');
  });
  it('an installed mod says Installed and offers no install', () => {
    expect(modTileState(here(), 'linux')).toEqual({ tone: 'success', label: 'Installed', canInstall: false });
  });
  it('a library mod that is not installed here says so and offers Install on this device', () => {
    expect(modTileState(elsewhere(), 'linux')).toEqual({ tone: 'neutral', label: 'In your library · not on this device', canInstall: true });
  });
  it('without Half-Life it says Needs Half-Life and offers no Install', () => {
    expect(modTileState(elsewhere(info({ halfLifeInstalled: false })), 'linux')).toEqual({ tone: 'warn', label: 'Needs Half-Life', canInstall: false });
  });
  it('off SteamOS it says it is not available yet, whatever else is true', () => {
    for (const os of ['macos', 'windows'] as const) {
      expect(modTileState(elsewhere(), os)).toEqual({ tone: 'neutral', label: 'Not available on this device yet', canInstall: false });
      expect(modTileState(elsewhere(info({ halfLifeInstalled: false })), os).label).toBe('Not available on this device yet');
    }
  });
  it('a mod that has left the catalog is listed but cannot be installed', () => {
    expect(modTileState(elsewhere(info({ catalogState: 'withdrawn' })), 'linux')).toEqual({ tone: 'neutral', label: 'No longer in the catalog', canInstall: false });
  });
  it('says the details are not available, not that the mod was withdrawn, when the catalog could not be read', () => {
    expect(modTileState(elsewhere(info({ catalogState: 'unavailable' })), 'linux')).toEqual({ tone: 'neutral', label: "Mod details aren't available right now.", canInstall: false });
  });
});
