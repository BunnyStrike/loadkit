import { isProtectedArg, type EffectiveProfile } from '../../shared/launch-profile';
import type { LaunchPlan } from '../runtime/process';

/**
 * Applies a per-game launch profile to a planned launch. Pure: with no profile the result is the plan plus the
 * transient args, exactly as before profiles existed.
 *
 * - Loadkit-required environment keys always keep the plan's value (or stay absent), whatever the profile says.
 * - Removal is exact-token, never touches protected (auth) args, and never the executable (`plan.args[0]`).
 * - Added args that are protected are skipped.
 */
export function applyProfileToPlan(plan: LaunchPlan, transientArgs: readonly string[], profile: EffectiveProfile | undefined,
  required: readonly string[]): LaunchPlan {
  const combined = [...plan.args, ...transientArgs];
  if (!profile) return { ...plan, args: combined };
  const removals = new Set(profile.removeArgs.map(entry => entry.value));
  const args = combined.filter((arg, index) => index === 0 || isProtectedArg(arg) || !removals.has(arg));
  for (const entry of profile.addArgs) if (!isProtectedArg(entry.value)) args.push(entry.value);
  const env: NodeJS.ProcessEnv = { ...plan.env };
  for (const [name, entry] of Object.entries(profile.env)) env[name] = entry.value;
  for (const key of required) {
    if (plan.env && key in plan.env) env[key] = plan.env[key]; else delete env[key];
  }
  return { ...plan, args, env };
}
