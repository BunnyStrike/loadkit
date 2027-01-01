import type { RecipeEntry, StepEntry } from './types';

/** The config roots the apply engine resolves (see main/apply/config-edit.ts). `prefix-userprofile`
 *  is the Wine prefix's user directory, available only for a Loadkit-managed install; main turns it
 *  manual where there is no such prefix. */
export const AUTOMATABLE_CONFIG_ROOTS: readonly string[] = ['install-dir', 'prefix-userprofile'];
/** The config formats the apply engine can edit. XML is deliberately absent: see config-edit.ts. */
export const AUTOMATABLE_CONFIG_FORMATS: readonly string[] = ['ini', 'cfg', 'json'];

export type LoadkitStepShape =
  | { target: 'loadkit-args'; action: 'add' | 'remove'; arg: string }
  | { target: 'loadkit-env'; name: string; value: string | null }
  | { target: 'loadkit-runner'; runner: string };

/** The meaning of a step aimed at Loadkit's own launch profile, or null when it is not well formed.
 *  Whether the values are SAFE is validateLayer's job; this only reads the step's own fields. */
export function loadkitStepShape(step: StepEntry): LoadkitStepShape | null {
  if (step.kind === 'launch-option' && step.target === 'loadkit-args') {
    if (typeof step.launchOption !== 'string' || step.launchOption.trim() === '') return null;
    if (step.argAction !== 'add' && step.argAction !== 'remove') return null;
    return { target: 'loadkit-args', action: step.argAction, arg: step.launchOption };
  }
  if (step.kind === 'proton-setting' && step.target === 'loadkit-env') {
    const text = step.protonSetting;
    const at = typeof text === 'string' ? text.indexOf('=') : -1;
    if (typeof text !== 'string' || at < 1) return null;
    return { target: 'loadkit-env', name: text.slice(0, at), value: at === text.length - 1 ? null : text.slice(at + 1) };
  }
  if (step.kind === 'proton-setting' && step.target === 'loadkit-runner') {
    if (typeof step.protonSetting !== 'string' || step.protonSetting.trim() === '') return null;
    return { target: 'loadkit-runner', runner: step.protonSetting };
  }
  return null;
}

/** Whether the apply engine can execute this step from its catalog data alone, mirroring each
 *  planner's own `manual` branches. Shared so the renderer and main judge "automatic" the same way:
 *  judging by step kind alone called an XML config edit automatic, so an archive + XML recipe
 *  auto-applied, read "Installed", and never prompted for the XML step again.
 *
 *  Necessary, not sufficient: whether an existing JSON file parses is a fact about the disk, so main
 *  also reports `automatable` from a real plan in its status (see recipeApplyStatus). */
export function stepIsAutomatable(step: StepEntry): boolean {
  switch (step.kind) {
    case 'archive':
      return !!step.artifact;
    case 'artifact':
      return !!step.artifact && !!step.artifactDest;
    case 'config-edit':
      return !!step.configFile && !!step.configKey && step.configValue !== undefined &&
        AUTOMATABLE_CONFIG_ROOTS.includes(step.configPathRoot ?? '') && AUTOMATABLE_CONFIG_FORMATS.includes(step.configFormat ?? '');
    case 'launch-option':
    case 'proton-setting':
      // Launch settings are written to Loadkit's own profile, so main decides managed vs not (its
      // plan turns these manual on an install Loadkit does not manage).
      return loadkitStepShape(step) !== null;
    default:
      return false;
  }
}

/** A recipe that may apply itself before launch with nobody watching: standard risk, and every
 *  step one the engine executes. Never drm-adjacent, never a manual or prefix-exec step, never a content
 *  mod, never an unverified recipe, and from the signed catalog only one whose signed trust level is
 *  official or verified (without a level its policy, `automaticApply: false`, stands). */
export function isAutomaticRecipe(recipe: RecipeEntry, options: { finishingApplied?: boolean } = {}): boolean {
  // Not even to finish: an unverified recipe only ever does something when a person presses Apply.
  if (recipe.trust === 'unverified') return false;
  // The signed catalog's policy is `automaticApply: false`; honour it before anything else. The one
  // exception is finishing a recipe the user already applied (see main's status `finishing`): its
  // steps are unchanged since that approval, so no step runs that the user did not already accept.
  return recipe.category !== 'mod' && recipe.id !== 'loadkit:they-hunger' && (recipe.automaticApply !== false || options.finishingApplied === true) && recipe.riskClass === 'standard' && recipe.steps.length > 0 && recipe.steps.every(stepIsAutomatable);
}
