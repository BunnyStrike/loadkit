import type { LoadkitApi } from '@shared/types';
import type { BenchmarkApi } from '@shared/bench-types';
import type { SubmissionApi } from '@shared/submission';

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
    // window.loadkit.submission.{context, send} (Task 10, LOAD user-submissions) - same
    // module-augmentation reasoning as `benchmark` above, and the same ONE-interface rule: the
    // signatures live in shared/submission.ts's `SubmissionApi`, which preload/index.ts's
    // runtime implementation is also typed against, so a rename on either side is a single type
    // error rather than a silent drift the renderer only meets as `undefined is not a function`.
    //
    // NEITHER method is "never rejects": ipcRenderer.invoke REJECTS when no handler is
    // registered (registration happens inside main's whenReady block, after telemetry), so both
    // call sites must catch. TipPanel does.
    submission: SubmissionApi;
  }
}

declare global {
  interface Window {
    loadkit: LoadkitApi;
  }

  // Battery Status API — deprecated from the DOM spec (so lib.dom.d.ts doesn't declare it) but
  // still present in Chromium/Electron, which is all this renderer ever runs in. See
  // components/MotionArt.tsx for why we still gate on it.
  interface BatteryManager extends EventTarget {
    charging: boolean;
    level: number;
  }

  interface Navigator {
    getBattery?: () => Promise<BatteryManager>;
  }
}

export {};
