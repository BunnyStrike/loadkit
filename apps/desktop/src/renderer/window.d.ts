import type { LoadkitApi } from '@shared/types';
import type { BenchmarkStartResult, BenchmarkTarget, ReattachResult } from '@shared/bench-types';

// window.loadkit.benchmark.{getTarget, start, reattach} (Task 7). Declared as a MODULE
// AUGMENTATION of LoadkitApi rather than as an edit to shared/types.ts — lane/loadkit-assets owns
// that file concurrently (see the task brief), and TypeScript interface merging via `declare
// module` is the standard way to extend a type you don't own without touching its source file.
declare module '@shared/types' {
  interface LoadkitApi {
    benchmark: {
      /** BenchmarkTarget for the game's slug (AppEntry.id / GameEntry.id — both `doc.slug` on
       *  the backend), or null if none is published. Never rejects. */
      getTarget(gameSlug: string): Promise<BenchmarkTarget | null>;
      /** Preflight + run a benchmark for the game's slug. See BenchmarkStartResult
       *  (shared/bench-types.ts) for the full discriminated result — in particular, 'in-progress'
       *  means a run is ALREADY driving the game and no new one was started. */
      start(gameSlug: string): Promise<BenchmarkStartResult>;
      /** Whether a benchmark left running by a previous Loadkit process is still in flight. Call
       *  this before ever offering to start a new one — see ReattachResult's doc comment for why
       *  'in-progress' and 'none' must never be treated the same. */
      reattach(): Promise<ReattachResult>;
    };
  }
}

declare global {
  interface Window {
    loadkit: LoadkitApi;
  }
}

export {};
