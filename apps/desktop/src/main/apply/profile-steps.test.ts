import { describe, expect, it } from 'vitest';
import type { StepEntry } from '../../shared/types';
import { isAutomaticRecipe, stepIsAutomatable } from '../../shared/recipe-automation';
import { mergeProfilePatches, planProfileStep, type ProfileChange } from './profile-steps';
import { qualifyRecipe } from './qualification';

const support = { knownRunner: (id: string) => id === 'umu-ge-proton-11-9' };
const args = (launchOption: string, argAction?: 'add' | 'remove'): StepEntry => ({ kind: 'launch-option', target: 'loadkit-args', launchOption, ...(argAction ? { argAction } : {}) });
const env = (protonSetting: string): StepEntry => ({ kind: 'proton-setting', target: 'loadkit-env', protonSetting });
const runner = (protonSetting: string): StepEntry => ({ kind: 'proton-setting', target: 'loadkit-runner', protonSetting });
const patchOf = (step: StepEntry) => {
  const r = planProfileStep(step, 3, support);
  if (r.status !== 'planned' || r.change.kind !== 'profile') throw new Error(`not planned: ${JSON.stringify(r)}`);
  return r.change;
};

describe('planProfileStep', () => {
  it('maps the three targets onto a layer patch and keeps the step index', () => {
    expect(patchOf(args('-windowed', 'add'))).toMatchObject({ kind: 'profile', stepIndex: 3, layerPatch: { addArgs: ['-windowed'] } });
    expect(patchOf(args('-novid', 'remove')).layerPatch).toEqual({ removeArgs: ['-novid'] });
    expect(patchOf(env('PROTON_NO_ESYNC=1')).layerPatch).toEqual({ env: { PROTON_NO_ESYNC: '1' } });
    expect(patchOf(env('WINEDLLOVERRIDES=dxgi=n,b')).layerPatch).toEqual({ env: { WINEDLLOVERRIDES: 'dxgi=n,b' } });
    expect(patchOf(env('PROTON_NO_ESYNC=')).layerPatch).toEqual({ env: { PROTON_NO_ESYNC: null } });
    expect(patchOf(runner('umu-ge-proton-11-9')).layerPatch).toEqual({ runner: 'umu-ge-proton-11-9' });
  });

  it('plans as manual without managed support, and refuses malformed steps', () => {
    expect(planProfileStep(env('PROTON_NO_ESYNC=1'), 0)).toMatchObject({ status: 'manual' });
    for (const bad of [args('-x'), args('', 'add'), args('-x', 'toggle' as never), env('NOEQUALS'), env('=1'), runner('  ')])
      expect(planProfileStep(bad, 0, support), JSON.stringify(bad)).toMatchObject({ status: 'refused' });
  });

  it('refuses unsafe settings with a fixed reason that never echoes the value', () => {
    const secret = 'hunter2-secret-value';
    for (const step of [env(`LD_PRELOAD=/tmp/${secret}.so`), env(`PATH=${secret}`), env(`MANGOHUD_CONFIG=exec=${secret}`), args(`-AUTH_PASSWORD=${secret}`, 'add'), args(`-epicapp=${secret}`, 'remove'), env(`SOME_RANDOM_VAR=${secret}`)]) {
      const r = planProfileStep(step, 0, support);
      expect(r.status).toBe('refused');
      expect(JSON.stringify(r)).not.toContain(secret);
    }
  });

  it('refuses a runner that is not on the registry, and does not name it', () => {
    const r = planProfileStep(runner('umu-evil-9000'), 0, support);
    expect(r).toMatchObject({ status: 'refused' });
    expect(JSON.stringify(r)).not.toContain('evil');
  });
});

describe('mergeProfilePatches', () => {
  const changes = (...steps: StepEntry[]): ProfileChange[] => steps.map(patchOf);
  it('folds steps into one layer where the last word wins', () => {
    expect(mergeProfilePatches(changes(env('DXVK_HUD=fps'), env('PROTON_NO_ESYNC=1'), env('DXVK_HUD=full'), runner('umu-ge-proton-11-9'))))
      .toEqual({ runner: 'umu-ge-proton-11-9', env: { DXVK_HUD: 'full', PROTON_NO_ESYNC: '1' } });
    expect(mergeProfilePatches(changes(args('-a', 'add'), args('-b', 'add'), args('-a', 'remove'), args('-c', 'remove'), args('-c', 'add'))))
      .toEqual({ addArgs: ['-b', '-c'], removeArgs: ['-a'] });
    expect(mergeProfilePatches([])).toEqual({});
  });
});

describe('automation and qualification', () => {
  it('treats well-formed loadkit steps as automatable and nothing else new', () => {
    expect(stepIsAutomatable(args('-x', 'add'))).toBe(true);
    expect(stepIsAutomatable(env('PROTON_NO_ESYNC=1'))).toBe(true);
    expect(stepIsAutomatable(runner('umu-ge-proton-11-9'))).toBe(true);
    expect(stepIsAutomatable(args('-x'))).toBe(false);
    expect(stepIsAutomatable(env('NOEQUALS'))).toBe(false);
    expect(stepIsAutomatable({ kind: 'launch-option', target: 'steam-launch-options', launchOption: '-x', argAction: 'add' })).toBe(false);
    expect(stepIsAutomatable({ kind: 'proton-setting', target: 'heroic-env', protonSetting: 'A=1' })).toBe(false);
    expect(stepIsAutomatable({ kind: 'launch-option', launchOption: '-x' })).toBe(false);
  });

  it('still honours the signed catalog refusing automatic apply', () => {
    const recipe = { riskClass: 'standard', steps: [env('PROTON_NO_ESYNC=1')] } as never;
    expect(isAutomaticRecipe(recipe)).toBe(true);
    expect(isAutomaticRecipe({ ...(recipe as object), automaticApply: false } as never)).toBe(false);
  });

  const profile = { store: 'gog', appId: '1', os: 'linux', arch: 'x64', launcher: 'loadkit', runner: 'independent', executable: 'g.exe', sha256: 'a'.repeat(64), checkedOn: '2026-09-13', evidence: 'https://example.com/t', observed: 'ok' };
  const recipe = { qualification: { version: 1, profiles: [profile] }, riskClass: 'standard', steps: [env('PROTON_NO_ESYNC=1') as never] };
  const facts = { store: 'gog', appId: '1', os: 'linux', arch: 'x64', launcher: 'loadkit', runner: 'proton', runnerVersion: '10.0-4' };
  const hash = async () => 'a'.repeat(64);

  it('requires launcher loadkit and counts launch settings as runner-independent', async () => {
    expect((await qualifyRecipe(recipe, facts, hash)).ok).toBe(true);
    expect((await qualifyRecipe({ ...recipe, steps: [args('-x', 'add') as never, runner('umu-ge-proton-11-9') as never] }, facts, hash)).ok).toBe(true);
    const other = { ...recipe, qualification: { version: 1, profiles: [{ ...profile, launcher: 'steam' }] } };
    expect((await qualifyRecipe(other, { ...facts, launcher: 'steam' }, hash)).ok).toBe(false);
    expect((await qualifyRecipe(recipe, { ...facts, launcher: 'heroic' }, hash)).ok).toBe(false);
  });

  it('does not make other targets runner-independent', async () => {
    const mixed = { ...recipe, steps: [env('PROTON_NO_ESYNC=1') as never, { kind: 'launch-option', target: 'steam-launch-options' } as never] };
    expect((await qualifyRecipe(mixed, facts, hash)).ok).toBe(false);
  });
});
