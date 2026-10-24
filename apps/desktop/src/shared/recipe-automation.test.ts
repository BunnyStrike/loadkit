import { describe, expect, it } from 'vitest';
import type { RecipeEntry, StepEntry } from './types';
import { isAutomaticRecipe, stepIsAutomatable } from './recipe-automation';

const artifact = { name: 'Patch', originUrl: 'https://example.test/p.zip', sha256: 'a'.repeat(64) };
const config = (over: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini', ...over,
});
const recipe = (steps: StepEntry[], over: Partial<RecipeEntry> = {}): RecipeEntry => ({
  id: 'r', title: 'R', category: 'fix', riskClass: 'standard', steps, appliesTo: [], provenance: [], verifiedOn: [], ...over,
});

describe('stepIsAutomatable', () => {
  it('accepts the file steps the engine can execute', () => {
    expect(stepIsAutomatable({ kind: 'archive', artifact })).toBe(true);
    expect(stepIsAutomatable({ kind: 'artifact', artifact, artifactDest: 'bin/x.dll' })).toBe(true);
    expect(stepIsAutomatable(config())).toBe(true);
    expect(stepIsAutomatable(config({ configFormat: 'cfg' }))).toBe(true);
    expect(stepIsAutomatable(config({ configFormat: 'json' }))).toBe(true);
  });

  // The engine plans each of these as `manual`. Judging by kind alone called them automatic, so an
  // archive + XML recipe auto-applied, read "Installed" and never prompted for the XML step again.
  it('rejects a config edit the engine would leave to a person', () => {
    expect(stepIsAutomatable(config({ configFormat: 'xml' }))).toBe(false);
    expect(stepIsAutomatable(config({ configFormat: 'yaml' }))).toBe(false);
    expect(stepIsAutomatable(config({ configPathRoot: 'proton-prefix' }))).toBe(false);
    expect(stepIsAutomatable(config({ configPathRoot: undefined }))).toBe(false);
    expect(stepIsAutomatable(config({ configKey: undefined }))).toBe(false);
    expect(stepIsAutomatable(config({ configValue: undefined }))).toBe(false);
  });

  it('rejects file steps missing what the engine needs, and every other kind', () => {
    expect(stepIsAutomatable({ kind: 'archive' })).toBe(false);
    expect(stepIsAutomatable({ kind: 'artifact', artifact })).toBe(false);
    for (const kind of ['manual', 'prefix-exec', 'launch-option', 'game-setting', 'proton-setting']) {
      expect(stepIsAutomatable({ kind })).toBe(false);
    }
  });
});

describe('isAutomaticRecipe', () => {
  it('requires standard risk and every step automatable', () => {
    expect(isAutomaticRecipe(recipe([{ kind: 'archive', artifact }, config()]))).toBe(true);
    expect(isAutomaticRecipe(recipe([{ kind: 'archive', artifact }, config({ configFormat: 'xml' })]))).toBe(false);
    expect(isAutomaticRecipe(recipe([{ kind: 'archive', artifact }], { riskClass: 'drm-adjacent' }))).toBe(false);
    expect(isAutomaticRecipe(recipe([]))).toBe(false);
    // The signed catalog's policy forbids unattended apply.
    expect(isAutomaticRecipe(recipe([{ kind: 'archive', artifact }], { automaticApply: false }))).toBe(false);
  });
});

it('never automatically installs content mods', () => {
  expect(isAutomaticRecipe(recipe([{ kind: 'archive', artifact }], { category: 'mod' }))).toBe(false);
});
