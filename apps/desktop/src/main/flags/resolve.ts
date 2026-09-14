import type { FlagSpec } from '../../shared/flags';

/** Context the stages are resolved against. Passed in rather than read from `process.env` here,
 *  so this module stays pure and the truth table is testable without touching the environment. */
export interface FlagContext {
  betaOptIn: boolean;
  internalUnlocked: boolean;
}

/** The entire flag policy. Generic over the spec array so tests can pass a fixture covering
 *  every stage without depending on the real registry; called with FLAGS it returns exactly
 *  Record<FlagName, boolean>.
 *
 *  Only declared names appear in the result, so a stale key left in the stored file can never
 *  surface as a flag. */
export function resolveFlags<S extends readonly FlagSpec[]>(
  specs: S,
  ctx: FlagContext,
): Record<S[number]['name'], boolean> {
  const out = {} as Record<S[number]['name'], boolean>;
  for (const spec of specs) {
    // Every stage is matched EXPLICITLY, including the last: a bare `else` would hand a future
    // fourth stage internalUnlocked, i.e. fail OPEN. An unrecognised stage stays off.
    const on =
      spec.stage === 'stable' ? true
      : spec.stage === 'beta' ? ctx.betaOptIn
      : spec.stage === 'internal' ? ctx.internalUnlocked
      : false;
    out[spec.name as S[number]['name']] = on;
  }
  return out;
}
