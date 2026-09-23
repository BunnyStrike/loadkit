import type { BenchmarkReveal, BenchmarkStartResult } from '../../shared/bench-types';

/**
 * Press Play's hand-off from the window that pressed Start to the window LoadKit recreates after
 * the run.
 *
 * A measured run destroys LoadKit's window for its whole duration (Invariant P: nothing of ours
 * composites while the game is being measured), so the renderer that called start() is gone
 * before start() resolves. The main process lives on; this slot, held there, is how the next
 * renderer learns "you are back from a benchmark, show its result". It is in memory on purpose:
 * it describes a run THIS process started, and a crashed or restarted LoadKit has no reveal to
 * give. Its evidence is never lost that way: the result is also in the persisted mailbox and in
 * the sealed bundles the readout reads.
 */
export interface RevealSlot {
  /** Record a start() for `gameSlug` that is about to run. It replaces what was recorded before
   *  only if it turns out to run. */
  track(gameSlug: string, gameName: string, run: Promise<BenchmarkStartResult>): void;
  /** The tracked run's outcome, once: later calls return null. Waits for the run when it has not
   *  finished yet (the recreated window can ask before the status file has been read). null when
   *  nothing was tracked, or the start never ran (refused, blocked, or rejected). */
  take(): Promise<BenchmarkReveal | null>;
}

export function createRevealSlot(): RevealSlot {
  let pending: { gameSlug: string; gameName: string; run: Promise<BenchmarkStartResult> } | null = null;
  return {
    track(gameSlug, gameName, run) {
      const entry = { gameSlug, gameName, run };
      const previous = pending;
      pending = entry;
      // A start that didn't run was answered in the window that asked (it still exists), so
      // there is nothing to reveal for it. Put back what it displaced: a second press answered
      // "in progress" must never cost the running benchmark its reveal (review finding).
      const drop = () => { if (pending === entry) pending = previous; };
      run.then((r) => { if (r.status !== 'ran') drop(); }, drop);
    },
    async take() {
      const entry = pending;
      if (!entry) return null;
      pending = null;
      let r: BenchmarkStartResult;
      try {
        r = await entry.run;
      } catch {
        return null;
      }
      if (r.status !== 'ran') return null;
      return { gameSlug: entry.gameSlug, gameName: entry.gameName, outcome: r.outcome, unverified: r.unverified };
    },
  };
}
