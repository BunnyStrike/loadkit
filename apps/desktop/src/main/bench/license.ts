// The single permission check-point every benchmark run entry point passes through before a run
// starts. apps/loadkit-site/components/Rigbench.tsx already publicly advertises "Free for
// personal use. Paid for content creators and professional use." — Layer 1 enforces none of
// that, but the seam has to exist NOW so a future paid tier is a change to the body of this one
// function, not a scavenger hunt through every call site that can kick off a run.
//
// Deliberately no arguments and no tier logic here: Layer 1 doesn't know what "content creator"
// or "professional use" even means yet (no account/tier data flows into loadkit-desktop). Adding
// a param or a branch pre-emptively would be guessing at a shape nothing has designed — see the
// task brief: "do not implement tiers, and do not scatter tier logic."
export interface BenchmarkPermission {
  permitted: true;
}

export function checkBenchmarkPermitted(): BenchmarkPermission {
  return { permitted: true };
}
