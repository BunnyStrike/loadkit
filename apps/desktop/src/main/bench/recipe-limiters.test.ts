import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOT_SUPPORTED, planLimiters, readRecipeLimiters } from './recipe-limiters';

const ALIEN = `id: alien-isolation
settings_map:
  resolution: "FullScreen Resolution 30bpp"
limiters:
  game_settings:
    "Vertical Sync": "Off"
platforms:
  linux:
    run_mode:      "proton"
    install_dir:   "{steamapps}/common/Alien Isolation"
  windows:
    run_mode:      "native"
`;
const STEAMOS_GAME = { os: 'linux', session: 'game' as const };

describe('readRecipeLimiters', () => {
  it('reads game_settings and the linux run_mode', () => {
    expect(readRecipeLimiters(ALIEN)).toEqual({ gameSettings: { 'Vertical Sync': 'Off' }, linuxRunMode: 'proton' });
  });
  it('reads nothing from a recipe without a limiters block', () => {
    expect(readRecipeLimiters('id: x\nplatforms:\n  linux:\n    run_mode: native\n')).toEqual({ gameSettings: {}, linuxRunMode: 'native' });
  });
  it('fails closed on garbage', () => {
    expect(readRecipeLimiters('\u0000{not yaml')).toEqual({ gameSettings: {}, linuxRunMode: null });
  });
  it('reads the real Alien Isolation recipe fixture', () => {
    const recipeBody = readFileSync(join(__dirname, '../../../../../rigbench/recipes/games/alien-isolation.yaml'), 'utf8');
    expect(readRecipeLimiters(recipeBody)).toEqual({ gameSettings: { 'Vertical Sync': 'Off' }, linuxRunMode: 'proton' });
  });
});

describe('planLimiters', () => {
  it('lifts the game setting and the Proton override on SteamOS Game Mode', () => {
    expect(planLimiters(ALIEN, STEAMOS_GAME)).toEqual({
      lift: [{ layer: 'game', label: 'Vertical Sync' }, { layer: 'proton', label: 'Proton vsync override' }],
      cannot: [],
    });
  });
  it('says it cannot lift the game layer when the recipe declares none', () => {
    const plan = planLimiters(ALIEN.replace(/limiters:\n  game_settings:\n    "Vertical Sync": "Off"\n/, ''), STEAMOS_GAME);
    expect(plan.lift).toEqual([{ layer: 'proton', label: 'Proton vsync override' }]);
    expect(plan.cannot).toEqual([{ layer: 'game', reason: 'This benchmark doesn’t say how to turn off the game’s own frame limit.' }]);
  });
  it.each([{ os: 'linux', session: 'desktop' as const }, { os: 'windows', session: 'desktop' as const }])(
    'lifts nothing outside SteamOS Game Mode (%o)', (platform) => {
      const plan = planLimiters(ALIEN, platform);
      expect(plan.lift).toEqual([]);
      expect(plan.cannot.every((c) => c.reason === NOT_SUPPORTED)).toBe(true);
    });
});
