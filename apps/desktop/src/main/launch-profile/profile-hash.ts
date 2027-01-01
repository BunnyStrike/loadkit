import { createHash } from 'node:crypto';
import { communityFixesOn, type EffectiveProfile } from '../../shared/launch-profile';

/** sha256 hex of the canonical {runner, env, addArgs, removeArgs} values (attribution excluded), plus community fixes when turned off. */
export function profileHash(effective: EffectiveProfile): string {
  const env = Object.fromEntries(Object.keys(effective.env).sort().map(k => [k, effective.env[k].value]));
  const canonical = JSON.stringify({
    runner: effective.runner?.value ?? null,
    env,
    addArgs: effective.addArgs.map(a => a.value),
    removeArgs: effective.removeArgs.map(a => a.value).sort(),
    ...(communityFixesOn(effective) ? {} : { communityFixes: false }),
  });
  return createHash('sha256').update(canonical).digest('hex');
}
