// @vitest-environment node
import { expect, it } from 'vitest';
import { catalogV2Schema, type CatalogV2 } from '@rig/catalog/catalog-format-v2';
import type { GameEntry, RecipeEntry, StepEntry } from '../shared/types';
import live from './fixtures/live-catalog-v2.json';
import legacy from './fixtures/legacy-games-feed.json';
import { adaptCatalog, artifactRefFor } from './catalog-adapter';
import { hashSteps, stepsHashMatches } from './apply/journal';
import { isAutomaticRecipe } from '../shared/recipe-automation';
import { joinLibrary } from './library-join';

// Snapshots of the production surfaces on 2026-10-13: the signed catalog (release 2, as accepted by
// the cache) and the unsigned legacy /api/v1/games feed it replaces.
const ORIGIN = 'https://dl.getloadkit.com';
const catalog = catalogV2Schema.parse(live) as CatalogV2;
const adapted = adaptCatalog(catalog, ORIGIN);
const legacyGames = legacy.games as unknown as GameEntry[];
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map(row => [row.id, row]));

/** Fields the signed schema cannot supply for an artifact (see catalog-adapter.ts). */
function stripSignedGaps(step: StepEntry): StepEntry {
  const copy: Record<string, unknown> = { ...step };
  for (const key of ['artifact', 'prefixExecArtifact']) {
    const ref = copy[key] as Record<string, unknown> | undefined;
    if (ref) copy[key] = { originUrl: ref.originUrl, sha256: ref.sha256 };
  }
  return copy as unknown as StepEntry;
}

it('the live signed catalog covers exactly the legacy games', () => {
  expect(adapted.map(g => g.id).sort()).toEqual(legacyGames.map(g => g.id).sort());
});

it('games keep every field the legacy feed carried for them', () => {
  const games = byId(adapted);
  for (const old of legacyGames) {
    const game = games.get(old.id)!;
    expect(game, old.id).toBeDefined();
    for (const key of ['name', 'steamAppId', 'epicId', 'gogId', 'battleNetId', 'summary'] as const) expect(game[key], `${old.id}.${key}`).toEqual(old[key]);
    expect(game.art).toEqual(old.art);
  }
  // Empty strings in the signed schema mean "absent": no summary key is invented.
  expect(games.get('alien-isolation')).not.toHaveProperty('summary');
});

it('recipes are legacy-equivalent: same id, prose, evidence and steps; artifacts keep url and sha256', () => {
  const games = byId(adapted);
  let compared = 0;
  for (const old of legacyGames) {
    const recipes = byId(games.get(old.id)!.recipes);
    expect([...recipes.keys()].sort()).toEqual(old.recipes.map(r => r.id).sort());
    for (const oldRecipe of old.recipes) {
      const recipe = recipes.get(oldRecipe.id) as RecipeEntry;
      for (const key of ['title', 'category', 'riskClass', 'problem', 'prerequisitesText', 'introText', 'caveatsText', 'appliesTo', 'provenance', 'verifiedOn', 'qualification'] as const)
        expect(recipe[key], `${oldRecipe.id}.${key}`).toEqual(oldRecipe[key]);
      expect(recipe.steps.map(stripSignedGaps), oldRecipe.id).toEqual(oldRecipe.steps.map(stripSignedGaps));
      compared++;
    }
  }
  expect(compared).toBe(2);
});

it('the recipe id is the slug; the catalog uuid is kept separately and automatic apply is off', () => {
  const dead = byId(adapted).get('dead-space-2')!;
  const marker = dead.recipes.find(r => r.id === 'dead-space-2-markerpatch')!;
  expect(marker.catalogRecipeId).toMatch(/^[0-9a-f-]{36}$/);
  expect(marker.automaticApply).toBe(false);
  expect(isAutomaticRecipe({ ...marker, steps: [{ kind: 'archive', artifact: marker.steps[0].artifact }] })).toBe(false);
});

it('origin artifacts carry the signed pin; the name is the signed URL file name, never invented', () => {
  const dead = byId(adapted).get('dead-space-2')!;
  const step = dead.recipes.find(r => r.id === 'dead-space-2-xteather')!.steps[0];
  expect(step.artifact).toEqual({
    name: 'XTEAther-standalone.zip', originUrl: 'https://github.com/Wemino/XTEAther/releases/download/1.0.0/XTEAther-standalone.zip',
    sha256: 'd00fd6a9dc45e927fae08b104dd137de1b676017674b42fea05e486bbdfa0dfd',
    signed: { kind: 'origin', artifact: { id: expect.any(String), revision: 1 } },
  });
  expect(step.artifact).not.toHaveProperty('mutates');
  expect(step.artifact).not.toHaveProperty('undo');
});

it('hosted descriptors resolve against the catalog origin with the signed delivery identity', () => {
  const deliveryId = '30000000-0000-4000-8000-000000000001';
  const ref = artifactRefFor({ artifact: { id: '30000000-0000-4000-8000-000000000002', revision: 3 }, deliveryId, sha256: 'c'.repeat(64), byteLength: 9,
    downloadPath: `/downloads/${deliveryId}/content` }, ORIGIN);
  expect(ref).toMatchObject({ hostedUrl: `${ORIGIN}/downloads/${deliveryId}/content`, sha256: 'c'.repeat(64),
    signed: { kind: 'hosted', deliveryId, byteLength: 9, downloadPath: `/downloads/${deliveryId}/content` } });
});

it('a recipe whose download is missing is withheld rather than shown without its file', () => {
  const broken = structuredClone(catalog);
  broken.games.find(g => g.slug === 'dead-space-2')!.recipes[0].downloads = [];
  const dead = adaptCatalog(broken, ORIGIN).find(g => g.id === 'dead-space-2')!;
  expect(dead.recipes).toHaveLength(1);
});

it('prefix-dependency components, unresolved working directories and null arguments translate', () => {
  const custom = structuredClone(catalog);
  const recipe = custom.games.find(g => g.slug === 'dead-space-2')!.recipes.find(r => r.slug === 'dead-space-2-xteather')!;
  const pin = recipe.downloads[0].artifact;
  recipe.steps = [
    { kind: 'prefix-dependency', depProvider: 'winetricks', depComponents: [{ value: 'vcrun2019' }, { value: 'dxvk' }] },
    { kind: 'prefix-exec', prefixExecArtifact: pin, prefixExecArgs: null, prefixExecWorkingDir: null },
    { kind: 'prefix-exec', prefixExecArtifact: pin, prefixExecArgs: '-x', prefixExecWorkingDir: { kind: 'unresolved-instruction', text: '<game folder>' } },
    { kind: 'archive', artifact: pin, artifactDest: 'bin' },
  ];
  const steps = adaptCatalog(custom, ORIGIN).find(g => g.id === 'dead-space-2')!.recipes.find(r => r.id === 'dead-space-2-xteather')!.steps;
  expect(steps[0].depComponents).toEqual(['vcrun2019', 'dxvk']);
  expect(steps[1]).not.toHaveProperty('prefixExecArgs');
  expect(steps[1]).not.toHaveProperty('prefixExecWorkingDir');
  expect(steps[2]).toMatchObject({ prefixExecArgs: '-x', prefixExecWorkingDir: '<game folder>' });
  expect(steps[3].artifactDest).toBe('bin');
});

it('the joined library behaves as it did on the legacy feed (store id lookups, device filter)', () => {
  const installed = [{ appId: '47780', name: 'Dead Space 2', installDir: '/games/ds2', store: 'steam' as const }];
  const rows = joinLibrary(installed, adapted, 'steam-machine');
  expect(rows[0].game?.id).toBe('dead-space-2');
  expect(rows[0].applicableRecipes.map(r => r.id).sort()).toEqual(['dead-space-2-markerpatch', 'dead-space-2-xteather']);
  expect(joinLibrary(installed, adapted, 'generic-desktop')[0].applicableRecipes).toEqual([]);
  const battleNet = joinLibrary([{ appId: 'fenris', name: 'Diablo IV', installDir: '/d', store: 'battlenet' as const }], adapted, 'steam-machine');
  expect(battleNet[0].game?.id).toBe('diablo-iv');
});

it('recipes applied under the legacy feed are not reported as updated upstream after the switch', () => {
  const dead = byId(adapted).get('dead-space-2')!;
  for (const old of legacyGames.find(g => g.id === 'dead-space-2')!.recipes) {
    const recipe = dead.recipes.find(r => r.id === old.id)!;
    expect(hashSteps(recipe.steps)).not.toBe(hashSteps(old.steps));
    expect(stepsHashMatches(hashSteps(old.steps), recipe.steps), old.id).toBe(true);
    expect(stepsHashMatches(hashSteps(recipe.steps), recipe.steps), old.id).toBe(true);
    // A genuinely different artifact (new sha256) still reads as changed.
    const changed = structuredClone(recipe.steps);
    changed[0].artifact!.sha256 = 'd'.repeat(64);
    expect(stepsHashMatches(hashSteps(old.steps), changed), old.id).toBe(false);
  }
});
