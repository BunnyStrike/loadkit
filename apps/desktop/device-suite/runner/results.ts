// Pass/fail rules for the controller device suite.

export type CheckStatus = 'pass' | 'fail' | 'flaky' | 'known-fail' | 'fixed' | 'skipped';

export interface CheckResult {
  id: string;
  scenario: string;
  model?: string;
  status: CheckStatus;
  detail: string;
  evidence?: string[];
  timings?: Record<string, number>;
}

/** The check the runner adds when the installed candidate changed during the run. It is treated like a runner error: exit 3, and no override excuses it. */
export const CANDIDATE_UNCHANGED_CHECK = 'suite.candidate-unchanged';

/** A check that is expected to fail until its ticket lands (see known-failures.json). */
export type KnownFailure = { check: string; reason: string; ticket: string };

/**
 * `first` is the first run's outcome, `rerun` the second run's (null when there was none).
 * A listed check that passes is `fixed`, so the list gets pruned instead of going stale.
 */
export function classify(
  first: boolean,
  rerun: boolean | null,
  known: KnownFailure[],
  id: string,
): CheckStatus {
  const listed = known.some((k) => k.check === id);
  if (first) return listed ? 'fixed' : 'pass';
  if (rerun === true) return 'flaky';
  return listed ? 'known-fail' : 'fail';
}

/** Ids that block the run: every fail, and a flaky check that was also flaky last run. */
export function blocking(results: CheckResult[], previousFlaky: string[]): string[] {
  return results
    .filter((r) => r.status === 'fail' || (r.status === 'flaky' && previousFlaky.includes(r.id)))
    .map((r) => r.id);
}
