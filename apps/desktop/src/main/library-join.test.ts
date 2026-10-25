import { describe, it, expect } from 'vitest';
import { joinLibrary, joinModEntries } from './library-join';
import type { ModLibraryMod } from '../shared/mods';
import type { GameEntry, InstalledGame } from '../shared/types';

const installed = (appId: string, name: string, store: InstalledGame['store'] = 'steam'): InstalledGame =>
  ({ appId, name, installDir: `/games/${name}`, store, libraryPath: store === 'steam' ? '/games' : undefined });

const recipe = (id: string, appliesTo: string[]) =>
  ({ id, title: id, category: 'fix', riskClass: 'standard', problem: 'p', steps: [], appliesTo, provenance: [], verifiedOn: [] }) as never;

const catalogGame = (ids: Partial<Pick<GameEntry, 'steamAppId' | 'epicId' | 'gogId'>>, recipes: unknown[] = []): GameEntry =>
  ({ id: 'ds', name: 'Dead Space', art: {}, recipes, ...ids }) as never;

describe('joinLibrary', () => {
  it('matches an installed game to its catalog row by steamAppId', () => {
    const result = joinLibrary([installed('1693980', 'Dead Space')],
      [catalogGame({ steamAppId: '1693980' })], 'steamdeck-lcd');
    expect(result[0].game?.id).toBe('ds');
  });

  it('keeps an installed game with NO catalog row', () => {
    const result = joinLibrary([installed('999', 'Unknown Game')], [], 'steamdeck-lcd');
    expect(result).toHaveLength(1);
    expect(result[0].game).toBeNull();
    expect(result[0].applicableRecipes).toEqual([]);
  });

  it('includes only recipes applicable to this device class', () => {
    const game = catalogGame({ steamAppId: '1693980' }, [
      recipe('for-lcd', ['steamdeck-lcd']),
      recipe('for-machine', ['steam-machine']),
    ]);
    const result = joinLibrary([installed('1693980', 'Dead Space')], [game], 'steamdeck-lcd');
    expect(result[0].applicableRecipes.map((r) => r.id)).toEqual(['for-lcd']);
  });

  it('includes a recipe that claims multiple classes including this one', () => {
    const game = catalogGame({ steamAppId: '1693980' }, [recipe('both', ['steamdeck-lcd', 'steam-machine'])]);
    const result = joinLibrary([installed('1693980', 'Dead Space')], [game], 'steam-machine');
    expect(result[0].applicableRecipes.map((r) => r.id)).toEqual(['both']);
  });

  it('sorts by name so the list is stable', () => {
    const result = joinLibrary(
      [installed('2', 'Zeta'), installed('1', 'Alpha')], [], 'steamdeck-lcd');
    expect(result.map((r) => r.installed.name)).toEqual(['Alpha', 'Zeta']);
  });

  // Part 3 — the store discriminator. A steam-scanned entry must only ever match a row by
  // steamAppId, never by a coincidentally-equal epicId/gogId on the same row.
  it('matches a steam entry by steamAppId and NOT by a coincidentally-equal epicId', () => {
    const game = catalogGame({ epicId: '1693980' }); // same string value, wrong field
    const result = joinLibrary([installed('1693980', 'Dead Space', 'steam')], [game], 'steamdeck-lcd');
    expect(result[0].game).toBeNull();
  });

  it('matches an epic entry by epicId', () => {
    const epicId = 'dc9d2e595d0e4650b35d659f90d41059';
    const game = catalogGame({ epicId });
    const result = joinLibrary([installed(epicId, 'Alan Wake 2', 'epic')], [game], 'steamdeck-lcd');
    expect(result[0].game?.id).toBe('ds');
  });

  it('matches a gog entry by gogId', () => {
    const gogId = '1234567890';
    const game = catalogGame({ gogId });
    const result = joinLibrary([installed(gogId, 'Some GOG Game', 'gog')], [game], 'steamdeck-lcd');
    expect(result[0].game?.id).toBe('ds');
  });

  it('keeps an entry whose store has no matching row, with game: null', () => {
    const game = catalogGame({ steamAppId: '1693980' }); // no epicId at all
    const result = joinLibrary(
      [installed('dc9d2e595d0e4650b35d659f90d41059', 'Alan Wake 2', 'epic')], [game], 'steamdeck-lcd');
    expect(result).toHaveLength(1);
    expect(result[0].game).toBeNull();
    expect(result[0].applicableRecipes).toEqual([]);
  });

  // Task 1 — a manually-added game has no catalog id to key off of at all. Regression guard for
  // the unknown-store TypeError: before STORE_ID_FIELD/buildLookup had a 'manual' entry,
  // lookup['manual'] was undefined and `.get()` on it threw inside joinLibrary.
  it('resolves a manual entry to game: null without throwing', () => {
    const game = catalogGame({ steamAppId: '1693980' });
    expect(() => joinLibrary(
      [installed('manual-1', 'My Own Game', 'manual')], [game], 'steamdeck-lcd')).not.toThrow();
    const result = joinLibrary(
      [installed('manual-1', 'My Own Game', 'manual')], [game], 'steamdeck-lcd');
    expect(result).toHaveLength(1);
    expect(result[0].game).toBeNull();
    expect(result[0].applicableRecipes).toEqual([]);
  });

  // Task 1 review fix — the invariant, not a coincidence. GameEntry.id is MANDATORY (unlike the
  // optional steamAppId/epicId/gogId), so buildLookup DOES populate lookup['manual'] with every
  // catalog game keyed by its real id — STORE_ID_FIELD.manual only exists to satisfy the
  // `satisfies Record<store, keyof GameEntry>` constraint. Without joinLibrary's explicit
  // `entry.store === 'manual' ? null : …` special-case, a manual InstalledGame whose appId
  // happens to equal a catalog GameEntry.id (e.g. an id collision, or a future bug that seeds
  // appId from something id-shaped) would silently "match" that row and inherit its recipes.
  // This must hold structurally, not by luck of the fixture ids never colliding.
  it('a manual entry whose appId equals a real catalog GameEntry.id still resolves to game: null', () => {
    const game = catalogGame({ steamAppId: '1693980' }, [recipe('r1', ['steamdeck-lcd'])]); // id: 'ds'
    const result = joinLibrary([installed('ds', 'My Own Game', 'manual')], [game], 'steamdeck-lcd');
    expect(result).toHaveLength(1);
    expect(result[0].game).toBeNull();
    expect(result[0].applicableRecipes).toEqual([]);
  });
});


describe('Steam ownership join', () => {
  it('merges ownership with the Steam installation and keeps other stores/manual rows', () => {
    const owned = [{ appId: '620', name: 'Portal 2' }, { appId: '999', name: 'Unknown owned' }];
    const local = [installed('620', 'Portal 2'), installed('620', 'Epic collision', 'epic'), installed('mine', 'Manual', 'manual'), installed('10', 'Local only')];
    const rows = joinLibrary(local, [catalogGame({ steamAppId: '620' })], 'steamdeck-lcd', owned);
    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.owned?.appId === '620')).toHaveLength(1);
    expect(rows.find((row) => row.owned?.appId === '620')?.installed).toEqual(local[0]);
    expect(rows.find((row) => row.installed?.store === 'epic')?.owned).toBeUndefined();
    expect(rows.find((row) => row.installed?.store === 'manual')?.game).toBeNull();
    expect(rows.find((row) => row.installed?.appId === '10')?.owned).toBeUndefined();
    expect(rows.find((row) => row.owned?.appId === '999')).toEqual({ installed: null, owned: owned[1], game: null, applicableRecipes: [] });
  });

  it('matches curated content by Steam ID for owned-only titles without inventing paths', () => {
    const curated = catalogGame({ steamAppId: '620' }, [recipe('lcd', ['steamdeck-lcd'])]);
    const rows = joinLibrary([], [curated, catalogGame({ epicId: '999' })], 'steamdeck-lcd', [
      { appId: '620', name: 'Portal 2' }, { appId: '999', name: 'Unknown' }, { appId: '620', name: 'Portal 2' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ installed: null, game: curated, applicableRecipes: [{ id: 'lcd' }] });
    expect(rows[1].game).toBeNull();
    expect(rows.every((row) => row.installed === null)).toBe(true);
  });
});

it('keeps identical Steam and GOG ids as separate copies and joins GOG by its own catalog id', () => {
  const rows = joinLibrary([], [catalogGame({ gogId: '123' })], 'generic-desktop',
    [{ appId: '123', name: 'Steam copy' }], [{ appId: '123', name: 'GOG copy' }]);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ installed: null, owned: { store: 'gog', appId: '123' }, game: { id: 'ds' } });
  expect(rows[1].game).toBeNull();
});
it('does not duplicate an installed GOG copy or match an installed Steam copy to GOG ownership', () => {
  const rows = joinLibrary([installed('123', 'Installed GOG', 'gog'), installed('123', 'Steam', 'steam')], [], 'generic-desktop', [], [{ appId: '123', name: 'Owned GOG' }]);
  expect(rows).toHaveLength(2);
  expect(rows[0].owned?.store).toBe('gog');
  expect(rows[1].owned).toBeUndefined();
});

it('merges Epic ownership with a matching install without colliding with Steam or GOG', () => {
  const installed = [{ store: 'epic' as const, appId: 'Example', name: 'Local game', installDir: '/games/example' }];
  const rows = joinLibrary(installed, [], 'generic-linux', [{ appId: 'Example', name: 'Steam copy' }], [{ appId: 'Example', name: 'GOG copy' }], [{ appId: 'Example', name: 'Epic copy' }, { appId: 'Another', name: 'Another Epic game' }]);
  expect(rows).toHaveLength(4);
  expect(rows.find(r => r.installed)?.owned?.store).toBe('epic');
  expect(rows.find(r => r.owned?.appId === 'Another')?.installed).toBeNull();
});

it('joins Battle.net only by its product code, never another store id', () => {
  const games: GameEntry[] = [{ id: 'diablo-iv', name: 'Diablo IV', battleNetId: 'fenris', art: {}, recipes: [] }, { id: 'unrelated', name: 'Unrelated', steamAppId: 'fenris', art: {}, recipes: [] }];
  const result = joinLibrary([{ appId: 'fenris', name: 'Diablo IV', store: 'battlenet', installDir: '/Games/Diablo IV' }], games, 'generic-desktop');
  expect(result[0].game?.id).toBe('diablo-iv');
  expect(result[0].owned).toBeUndefined();
});

it('prefers the managed Epic copy and marks it also in Heroic', () => {
  const managed = { ...installed('dc9d', 'Alan Wake 2', 'epic'), installDir: '/managed', managed: true };
  const heroic = { ...installed('dc9d', 'Alan Wake 2', 'epic'), installDir: '/heroic' };
  const other = installed('zzz', 'Other Heroic Game', 'epic');
  const rows = joinLibrary([heroic, managed, other], [], 'steamdeck-lcd');
  const aw2 = rows.filter(row => row.installed?.appId === 'dc9d');
  expect(aw2).toHaveLength(1);
  expect(aw2[0].installed).toMatchObject({ installDir: '/managed', managed: true });
  expect(aw2[0]).toMatchObject({ alsoIn: 'heroic' });
  const heroicOnly = rows.find(row => row.installed?.appId === 'zzz')!;
  expect(heroicOnly.installed).toMatchObject({ installDir: '/games/Other Heroic Game' });
  expect(heroicOnly).not.toHaveProperty('alsoIn');
  const managedOnly = joinLibrary([managed], [], 'steamdeck-lcd')[0];
  expect(managedOnly).not.toHaveProperty('alsoIn');
});

describe('joinModEntries', () => {
  const halfLife = (): ReturnType<typeof joinLibrary> => joinLibrary([installed('70', 'Half-Life')],
    [catalogGame({ steamAppId: '70' })].map(g => ({ ...g, art: { 'hero-wide': { url: 'https://hl/hero.jpg' }, 'cover-2:3': { url: 'https://hl/cover.jpg' } } })), 'steam-machine');
  const mod = (over: Partial<ModLibraryMod> = {}): ModLibraryMod => ({ modId: 'they-hunger', title: 'They Hunger', inLibrary: true, installed: true, catalogState: 'listed', ...over });
  const withArt = (cover = 'loadkit-art:///cache/tiles/c.img') => ({ authors: [], summary: '', sourceUrl: '', sizeBytes: 1, artwork: { cover } });

  it('returns the games untouched when there are no mods', () => {
    const rows = halfLife();
    expect(joinModEntries(rows, [])).toBe(rows);
  });
  it('gives an installed mod an installed entry (the base game folder, the mod id as its app id) and no recipes', () => {
    const [entry] = joinModEntries([], [mod()]);
    expect(entry.installed).toEqual({ appId: 'they-hunger', name: 'They Hunger', installDir: '', store: 'mod' });
    expect(entry.applicableRecipes).toEqual([]);
    expect(entry.game).toBeNull();
    const all = joinModEntries(halfLife(), [mod()]);
    expect(all.find(e => e.installed?.store === 'mod')!.installed!.installDir).toBe('/games/Half-Life');
  });
  it('gives a library mod that is not installed here an owned-style entry, so installed is null', () => {
    const [entry] = joinModEntries(halfLife(), [mod({ installed: false })]).filter(e => e.owned?.store === 'mod');
    expect(entry.installed).toBeNull();
    expect(entry.owned).toEqual({ appId: 'they-hunger', name: 'They Hunger', store: 'mod' });
    expect(entry.mod).toMatchObject({ inLibrary: true, halfLifeInstalled: true, catalogState: 'listed' });
  });
  it('says when Half-Life is not installed here, and still draws the mod with Half-Life’s own art from the catalog', () => {
    const [entry] = joinModEntries([], [mod({ installed: false })], [{ ...catalogGame({ steamAppId: '70' }), art: { 'cover-2:3': { url: 'https://hl/catalog-cover.jpg' } } }]);
    expect(entry.mod?.halfLifeInstalled).toBe(false);
    expect(entry.mod?.art).toEqual({ 'cover-2:3': { url: 'https://hl/catalog-cover.jpg' } });
  });
  it('uses the art of Half-Life’s owned row when it is owned but not installed', () => {
    const ownedHl = joinLibrary([], [catalogGame({ steamAppId: '70' })], 'steam-machine', [{ appId: '70', name: 'Half-Life' }]).map(r => ({ ...r, storeMetadata: { cover: 'https://store/hl.jpg' } }));
    const [entry] = joinModEntries(ownedHl, [mod({ installed: false })]).filter(e => e.owned?.store === 'mod');
    expect(entry.mod).toMatchObject({ halfLifeInstalled: false, art: { 'cover-2:3': { url: 'https://store/hl.jpg' } } });
  });
  it('draws the mod from its own verified artwork, falling back to Half-Life’s image by image', () => {
    const withOwn = joinModEntries(halfLife(), [mod({ about: withArt() })]).find(e => e.installed?.store === 'mod')!;
    expect(withOwn.mod!.art).toEqual({ 'cover-2:3': { url: 'loadkit-art:///cache/tiles/c.img' }, 'hero-wide': { url: 'https://hl/hero.jpg' } });
    const bare = joinModEntries(halfLife(), [mod()]).find(e => e.installed?.store === 'mod')!;
    expect(bare.mod!.art).toEqual({ 'cover-2:3': { url: 'https://hl/cover.jpg' }, 'hero-wide': { url: 'https://hl/hero.jpg' } });
  });
  it('sorts mods in among the games by name, and a mod never gets a catalog row by coincidence of ids', () => {
    const rows = joinLibrary([installed('1', 'Alpha'), installed('3', 'Zeta')], [catalogGame({ steamAppId: 'they-hunger' })], 'steam-machine');
    expect(joinModEntries(rows, [mod({ installed: false })]).map(e => (e.installed ?? e.owned!).name)).toEqual(['Alpha', 'They Hunger', 'Zeta']);
    const asInstalled = joinLibrary([installed('they-hunger', 'They Hunger', 'mod')], [catalogGame({ steamAppId: 'they-hunger', gogId: 'they-hunger' })], 'steam-machine');
    expect(asInstalled[0].game).toBeNull();
  });
});
