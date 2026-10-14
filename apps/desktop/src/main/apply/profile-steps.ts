import { validateLayer, type ProfileLayer } from '../../shared/launch-profile';
import { loadkitStepShape } from '../../shared/recipe-automation';
import type { StepEntry } from '../../shared/types';
import type { PlanResult, PlannedChange } from './types';

/** A recipe's launch settings, without the source Loadkit stamps on when it stores the layer. */
export type ProfilePatch = Omit<ProfileLayer, 'source'>;
export type ProfileChange = Extract<PlannedChange, { kind: 'profile' }>;
export type RecipeProfileLayer = ProfileLayer & { source: { kind: 'recipe'; recipeId: string; journalKey: string; title?: string } };

/** What planning needs to know that a step cannot say for itself. Its presence means the install is
 *  Loadkit-managed (the only kind that has a launch profile); a runner id is checked against the
 *  application-owned registry, never against whatever the catalog names. */
export interface ProfilePlanSupport { knownRunner(releaseId: string): boolean }

const NOT_MANAGED = 'Launch settings can only be changed automatically on a Loadkit-managed installation. Apply this step by hand.';
const INCOMPLETE = 'This launch setting step is incomplete.';
const UNKNOWN_RUNNER = 'This recipe names a runner build that Loadkit does not know.';
const PLACEHOLDER = { kind: 'recipe', recipeId: '', journalKey: '' } as const;

/** Steps aimed at Loadkit's own launch profile, whether or not they are well formed. */
const KNOWN_TARGETS = ['loadkit-args', 'loadkit-env', 'loadkit-runner'];
export function isProfileStep(step: StepEntry): boolean {
  return (step.kind === 'launch-option' || step.kind === 'proton-setting') && typeof step.target === 'string' && step.target.startsWith('loadkit-');
}

/** Fixed, value-free reasons: the messages validateLayer produces never echo what was submitted. */
export function profilePatchProblem(patch: ProfilePatch): string | null {
  const messages = [...new Set(validateLayer({ ...patch, source: PLACEHOLDER }).map((error) => error.message))];
  return messages.length ? messages.join(' ') : null;
}

export function planProfileStep(step: StepEntry, stepIndex: number, support?: ProfilePlanSupport): PlanResult {
  // A loadkit-* target this build does not know is newer content: leave that step to a person
  // rather than refusing the whole recipe. Malformed KNOWN targets still refuse below.
  if (!KNOWN_TARGETS.includes(step.target ?? '')) return { status: 'manual', reason: 'This launch setting needs a newer version of Loadkit. Apply it by hand.' };
  if (!support) return { status: 'manual', reason: NOT_MANAGED };
  const shape = loadkitStepShape(step);
  if (!shape) return { status: 'refused', reason: INCOMPLETE };
  let layerPatch: ProfilePatch;
  let summary: string;
  if (shape.target === 'loadkit-args') {
    layerPatch = shape.action === 'add' ? { addArgs: [shape.arg] } : { removeArgs: [shape.arg] };
    summary = shape.action === 'add' ? 'Add a launch argument' : 'Remove a launch argument';
  } else if (shape.target === 'loadkit-env') {
    layerPatch = { env: { [shape.name]: shape.value } };
    summary = shape.value === null ? `Unset ${shape.name}` : `Set ${shape.name}`;
  } else {
    if (!support.knownRunner(shape.runner)) return { status: 'refused', reason: UNKNOWN_RUNNER };
    layerPatch = { runner: shape.runner };
    summary = 'Use a specific runner build';
  }
  const problem = profilePatchProblem(layerPatch);
  if (problem) return { status: 'refused', reason: problem };
  return { status: 'planned', change: { kind: 'profile', stepIndex, layerPatch, summary } };
}

/** Folds every profile step of one recipe into the single layer it stores. Steps apply in order and
 *  the last word on a variable, a runner or an argument wins, so the result is what running the
 *  steps one after another would have left. */
export function mergeProfilePatches(changes: ProfileChange[]): ProfilePatch {
  const env: Record<string, string | null> = {};
  const args = new Map<string, 'add' | 'remove'>();
  let runner: string | undefined;
  for (const { layerPatch } of changes) {
    if (layerPatch.runner !== undefined) runner = layerPatch.runner;
    Object.assign(env, layerPatch.env);
    for (const arg of layerPatch.removeArgs ?? []) { args.delete(arg); args.set(arg, 'remove'); }
    for (const arg of layerPatch.addArgs ?? []) { args.delete(arg); args.set(arg, 'add'); }
  }
  const pick = (action: 'add' | 'remove') => [...args].filter(([, a]) => a === action).map(([arg]) => arg);
  const addArgs = pick('add'), removeArgs = pick('remove');
  return {
    ...(runner !== undefined ? { runner } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(addArgs.length ? { addArgs } : {}),
    ...(removeArgs.length ? { removeArgs } : {}),
  };
}

export function profileChanges(changes: PlannedChange[]): ProfileChange[] {
  return changes.filter((change): change is ProfileChange => change.kind === 'profile');
}

/** One recipe layer per recipe per installation. The apply journal's key names the installation
 *  (every recipe on it shares that key), so the recipe id is part of the layer's identity: without
 *  it a second recipe would silently replace the first one's layer. */
export function profileLayerKey(journalKey: string, recipeId: string): string {
  return `${journalKey}#${recipeId}`;
}

export function recipeProfileLayer(recipe: { id: string; title?: string }, layerKey: string, patch: ProfilePatch): RecipeProfileLayer {
  return { ...patch, source: { kind: 'recipe', recipeId: recipe.id, journalKey: layerKey, ...(recipe.title ? { title: recipe.title } : {}) } };
}

const sortedEnv = (env: Record<string, string | null> | undefined) =>
  env ? Object.fromEntries(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : undefined;
const canonical = (patch: ProfilePatch) => JSON.stringify([patch.runner ?? null, sortedEnv(patch.env) ?? null, patch.addArgs ?? [], patch.removeArgs ?? [], patch.toggles ? sortedEnv(patch.toggles as never) : null, patch.confirmedDowngrade ?? null]);

/** Whether a stored layer says exactly what the recipe's current steps say. */
export function layerMatchesPatch(layer: ProfilePatch, patch: ProfilePatch): boolean {
  return canonical(layer) === canonical(patch);
}
