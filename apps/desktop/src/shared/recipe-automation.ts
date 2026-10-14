import type { RecipeEntry, StepEntry } from './types';

/** The only config root the apply engine resolves (see main/apply/config-edit.ts). */
export const AUTOMATABLE_CONFIG_ROOT = 'install-dir';
/** The config formats the apply engine can edit. XML is deliberately absent: see config-edit.ts. */
export const AUTOMATABLE_CONFIG_FORMATS: readonly string[] = ['ini', 'cfg', 'json'];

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
        step.configPathRoot === AUTOMATABLE_CONFIG_ROOT && AUTOMATABLE_CONFIG_FORMATS.includes(step.configFormat ?? '');
    default:
      return false;
  }
}

/** A recipe that may apply itself before launch with nobody watching: standard risk, and every
 *  step one the engine executes. Never drm-adjacent, never a manual or prefix-exec step, never a
 *  recipe from the signed catalog (its policy forbids unattended apply). */
export function isAutomaticRecipe(recipe: RecipeEntry): boolean {
  // The signed catalog's policy is `automaticApply: false`; honour it before anything else.
  return recipe.automaticApply !== false && recipe.riskClass === 'standard' && recipe.steps.length > 0 && recipe.steps.every(stepIsAutomatable);
}
