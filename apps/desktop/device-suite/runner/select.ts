// What `--only` means. An entry is a scenario id (`handoff`) or a check-id prefix (`handoff.game.probe`):
// it selects the id equal to it and every id under it (`<entry>.…`). Nothing is selected by a longer word that
// merely starts with it. With no entries, everything is selected.
import type { CheckResult } from './results';

const under = (entry: string, id: string) => id === entry || id.startsWith(`${entry}.`);

/** Is this check id asked for? */
export function selects(only: readonly string[] | undefined, id: string): boolean {
  return only === undefined || only.some((entry) => under(entry, id));
}

/** Does this scenario have to run? Yes when an entry is its id or sits under it (`handoff.launch` for `handoff`). */
export function scenarioRuns(only: readonly string[] | undefined, scenarioId: string): boolean {
  return only === undefined || only.some((entry) => under(scenarioId, entry));
}

/** Entries that no scenario owns, which is always a typo. */
export function unknownEntries(only: readonly string[] | undefined, scenarioIds: readonly string[]): string[] {
  return (only ?? []).filter((entry) => !scenarioIds.some((id) => under(id, entry)));
}

/** What the scenario failing as a whole leaves behind (`<id>.error`, `<id>.timeout`): never hidden by a filter. */
const SCENARIO_FAILURE = /\.(error|timeout)$/;

/** Keeps the results that were asked for. A scenario's own error or timeout is kept: it explains the missing ones. */
export function filterResults(only: readonly string[] | undefined, results: CheckResult[]): CheckResult[] {
  return only === undefined ? results : results.filter((r) => selects(only, r.id) || (r.status === 'fail' && SCENARIO_FAILURE.test(r.id)));
}
