import { expect, it, vi } from 'vitest';
import { qualifyRecipe } from './qualification';
const profile = { store: 'steam', appId: '123', os: 'windows', arch: 'x64', launcher: 'steam', runner: 'native', executable: 'game.exe', sha256: 'a'.repeat(64), checkedOn: '2026-09-13', evidence: 'https://example.com/test', observed: 'Launch and patch verified' };
const facts = { store: 'steam', appId: '123', os: 'windows', arch: 'x64', launcher: 'steam', runner: 'native', runnerVersion: undefined };
const recipe = { qualification: { version: 1, profiles: [profile] }, riskClass: 'standard', steps: [{ kind: 'archive' }] };
it('qualifies an exact tested copy and rejects another store or binary', async () => {
  const hash = vi.fn(async () => 'a'.repeat(64));
  expect((await qualifyRecipe(recipe, facts, hash)).ok).toBe(true);
  expect((await qualifyRecipe(recipe, { ...facts, store: 'epic' }, hash)).ok).toBe(false);
  expect((await qualifyRecipe(recipe, facts, async () => 'b'.repeat(64))).ok).toBe(false);
});
it('keeps unknown, malformed and DRM-adjacent recipes read-only', async () => {
  const hash = vi.fn(async () => 'a'.repeat(64));
  for (const change of [{ qualification: undefined }, { qualification: { version: 2 } }, { riskClass: 'drm-adjacent' }])
    expect((await qualifyRecipe({ ...recipe, ...change }, facts, hash)).ok).toBe(false);
  expect(hash).not.toHaveBeenCalled();
});
it('requires exact runner evidence and never treats a Steam setting as Heroic', async () => {
  const proton = { ...profile, runner: 'proton', runnerVersion: 'tested-build' };
  const r = { ...recipe, qualification: { version: 1, profiles: [proton] } };
  const hash = async () => 'a'.repeat(64);
  expect((await qualifyRecipe(r, { ...facts, runner: 'proton', runnerVersion: 'tested-build' }, hash)).ok).toBe(true);
  expect((await qualifyRecipe(r, { ...facts, runner: 'proton', runnerVersion: 'other-build' }, hash)).ok).toBe(false);
  expect((await qualifyRecipe({ ...recipe, steps: [{ kind: 'launch-option', target: 'heroic-env' }] }, facts, hash)).ok).toBe(false);
});
it('independent profiles cannot qualify prefix or launcher-dependent steps', async () => {
  const r = { ...recipe, qualification: { version: 1, profiles: [{ ...profile, runner: 'independent' }] } };
  const hash = async () => 'a'.repeat(64);
  expect((await qualifyRecipe(r, { ...facts, runner: 'unknown' }, hash)).ok).toBe(true);
  expect((await qualifyRecipe({ ...r, steps: [{ kind: 'prefix-exec' }] }, facts, hash)).ok).toBe(false);
  expect((await qualifyRecipe({ ...r, steps: [{ kind: 'config-edit' }] }, facts, hash)).ok).toBe(false);
  expect((await qualifyRecipe({ ...r, steps: [{ kind: 'artifact', artifactDest: '<downloads>/patch.zip' }] }, facts, hash)).ok).toBe(false);
  expect((await qualifyRecipe({ ...r, steps: [{ kind: 'artifact', artifactDest: 'patch/fix.dll' }] }, facts, hash)).ok).toBe(true);
});
it('rejects traversal and missing files without guessing a compatible version', async () => {
  const r = { ...recipe, qualification: { version: 1, profiles: [{ ...profile, executable: '../game.exe' }] } };
  const hash = vi.fn(async () => null);
  expect((await qualifyRecipe(r, facts, hash)).ok).toBe(false);
  expect(hash).not.toHaveBeenCalled();
  expect((await qualifyRecipe(recipe, facts, hash)).ok).toBe(false);
});
