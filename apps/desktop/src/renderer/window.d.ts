import type { LoadkitApi } from '@shared/types';
import type { BenchmarkApi } from '@shared/bench-types';

// window.loadkit.benchmark.{getTarget, start, reattach} (Task 7). Declared as a MODULE
// AUGMENTATION of LoadkitApi rather than as an edit to shared/types.ts — lane/loadkit-assets owns
// that file concurrently (see the task brief), and TypeScript interface merging via `declare
// module` is the standard way to extend a type you don't own without touching its source file.
//
// References the ONE `BenchmarkApi` interface (bench-types.ts) rather than hand-typing the same
// three signatures again (fix round 1, Minor) — preload/index.ts's runtime implementation
// references the same interface, so a rename in either place is a single type error instead of a
// silent drift that only shows up as a runtime `undefined is not a function`.
declare module '@shared/types' {
  interface LoadkitApi {
    benchmark: BenchmarkApi;
  }
}

declare global {
  interface Window {
    loadkit: LoadkitApi;
  }
}

export {};
